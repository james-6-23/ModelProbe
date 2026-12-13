//! Image Generation & Text-to-Speech (TTS) probing and interactive generation.
//!
//! Supports:
//! - OpenAI-compatible `POST /v1/images/generations` (`b64_json`, `url`, or raw image bytes)
//! - Chat-based image generation `POST /v1/chat/completions` (OpenRouter `modalities: ["image", "text"]`,
//!   New API `gpt-4o-image` / `gemini-*-image` markdown or inline data URIs)
//! - Google Gemini Native image generation (`:predict` for Imagen, `:generateContent` with
//!   `responseModalities: ["TEXT", "IMAGE"]` for Gemini image models)
//! - OpenAI-compatible `POST /v1/audio/speech` (streaming TTFT + MP3/WAV/Opus/AAC/FLAC magic verification)
//! - Google Gemini Native TTS (`:generateContent` with `responseModalities: ["AUDIO"]`,
//!   automatically wrapping raw `audio/L16` / `audio/pcm` into playable RIFF WAV).

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use base64::Engine as _;
use futures::StreamExt;
use reqwest::header::HeaderMap;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::watch;

use super::parser::{extract_host, is_loopback_or_lan_host};
use super::protocols::{
    apply_client_identity, apply_protocol_auth, attach_exchange, build_protocol_endpoint_url,
    classify_http_error, classify_reqwest_error, clean_gemini_model_id, collect_sanitized_headers,
    collect_sanitized_request_headers, extract_concise_error_detail, failed_probe_result,
    format_reqwest_error, looks_like_html, normalize_base_url, openai_v1_base, read_bounded_bytes,
    scrub_secret, strip_version_suffix, truncate_chars, validate_http_url, ProbeModelRequest,
    MAX_ERROR_BODY_BYTES,
};
use super::{
    ProbeErrorCategory, ProbeModelResult, ProbeModelStatus, ProbeProfile, ProtocolKind,
    SecretString,
};
use crate::{Error, Result};

/// Maximum media payload size (16 MiB) for image and audio responses (`CONTRACT.md` §3.4.4).
pub const MAX_MEDIA_BYTES: usize = 16 * 1024 * 1024;
/// Per-probe total timeout for image generation (rendering often takes 15–60s).
pub const IMAGE_PROBE_TOTAL_TIMEOUT: Duration = Duration::from_secs(90);
/// Per-probe total timeout for TTS audio synthesis.
pub const TTS_PROBE_TOTAL_TIMEOUT: Duration = Duration::from_secs(45);

const DEFAULT_IMAGE_PROBE_PROMPT: &str =
    "A minimal flat red circle icon on a clean white background";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TtsOutputFormat {
    #[default]
    Mp3,
    Wav,
    Opus,
    Aac,
    Flac,
}

impl TtsOutputFormat {
    pub fn as_wire_str(self) -> &'static str {
        match self {
            Self::Mp3 => "mp3",
            Self::Wav => "wav",
            Self::Opus => "opus",
            Self::Aac => "aac",
            Self::Flac => "flac",
        }
    }
}

#[derive(Debug, Clone)]
pub struct GenerateImageRequest {
    pub base_url: String,
    pub raw_url_mode: bool,
    pub secret: Option<SecretString>,
    pub protocol: ProtocolKind,
    pub model_id: String,
    pub prompt: String,
    pub size: Option<String>,
    pub client_identity: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateImageResult {
    pub data_uri: String,
    pub mime_type: String,
    pub format: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub byte_length: usize,
    pub revised_prompt: Option<String>,
    pub returned_model: Option<String>,
    pub total_ms: u64,
    pub http_status: u16,
    pub endpoint_url: String,
}

#[derive(Debug, Clone)]
pub struct GenerateSpeechRequest {
    pub base_url: String,
    pub raw_url_mode: bool,
    pub secret: Option<SecretString>,
    pub protocol: ProtocolKind,
    pub model_id: String,
    pub input: String,
    pub voice: Option<String>,
    pub response_format: Option<TtsOutputFormat>,
    pub speed: Option<f64>,
    pub client_identity: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateSpeechResult {
    pub data_uri: String,
    pub mime_type: String,
    pub format: String,
    pub byte_length: usize,
    pub voice_used: String,
    pub ttft_ms: Option<u64>,
    pub total_ms: u64,
    pub http_status: u16,
    pub endpoint_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImageInspection {
    pub format: &'static str,
    pub mime_type: &'static str,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AudioInspection {
    pub format: &'static str,
    pub mime_type: &'static str,
}

/// Select a sensible default voice ID for the target TTS model and protocol.
pub fn default_tts_voice(model_id: &str, protocol: ProtocolKind) -> String {
    if protocol == ProtocolKind::GeminiNative {
        return "Kore".into();
    }
    let lower = model_id.trim().to_ascii_lowercase();
    let tail = lower.rsplit_once('/').map(|(_, t)| t).unwrap_or(&lower);
    if tail.contains("qwen") && tail.contains("tts") {
        "Cherry".into()
    } else if tail.contains("cosyvoice") {
        if model_id.contains('/') {
            format!("{}:alex", model_id.trim())
        } else {
            "alex".into()
        }
    } else if tail.starts_with("kokoro") {
        "af_heart".into()
    } else {
        "alloy".into()
    }
}

pub(crate) fn build_images_generations_url(base: &str, raw_url_mode: bool) -> String {
    let b = base.trim_end_matches('/');
    let lower = b.to_ascii_lowercase();
    if raw_url_mode {
        if lower.ends_with("/images/generations") {
            b.to_string()
        } else {
            format!("{b}/images/generations")
        }
    } else if lower.ends_with("/images/generations") {
        b.to_string()
    } else {
        format!("{}/images/generations", openai_v1_base(b, false))
    }
}

pub(crate) fn build_audio_speech_url(base: &str, raw_url_mode: bool) -> String {
    let b = base.trim_end_matches('/');
    let lower = b.to_ascii_lowercase();
    if raw_url_mode {
        if lower.ends_with("/audio/speech") {
            b.to_string()
        } else {
            format!("{b}/audio/speech")
        }
    } else if lower.ends_with("/audio/speech") {
        b.to_string()
    } else {
        format!("{}/audio/speech", openai_v1_base(b, false))
    }
}

fn build_gemini_model_action_url(
    base: &str,
    raw_url_mode: bool,
    model_id: &str,
    action: &str,
) -> String {
    let b = base.trim_end_matches('/');
    let lower = b.to_ascii_lowercase();
    let clean_model = clean_gemini_model_id(model_id);
    if raw_url_mode {
        if lower.contains(&format!(":{}", action.to_ascii_lowercase())) {
            b.to_string()
        } else {
            format!("{b}/models/{clean_model}:{action}")
        }
    } else if lower.ends_with("/v1beta") {
        format!("{b}/models/{clean_model}:{action}")
    } else {
        format!(
            "{}/v1beta/models/{clean_model}:{action}",
            strip_version_suffix(b)
        )
    }
}

fn format_byte_size(bytes: usize) -> String {
    if bytes >= 1024 * 1024 {
        format!("{:.2} MB", bytes as f64 / (1024.0 * 1024.0))
    } else if bytes >= 1024 {
        format!("{:.1} KB", bytes as f64 / 1024.0)
    } else {
        format!("{bytes} B")
    }
}

/// Inspect raw bytes for genuine PNG, JPEG, WebP, or GIF signatures and dimensions.
pub fn inspect_image_bytes(bytes: &[u8]) -> Option<ImageInspection> {
    if bytes.len() < 10 {
        return None;
    }

    // PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR
    if bytes.len() >= 24 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        return Some(ImageInspection {
            format: "PNG",
            mime_type: "image/png",
            width: (w > 0).then_some(w),
            height: (h > 0).then_some(h),
        });
    }

    // JPEG: FF D8 FF
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        let (width, height) = parse_jpeg_dimensions(bytes);
        return Some(ImageInspection {
            format: "JPEG",
            mime_type: "image/jpeg",
            width,
            height,
        });
    }

    // WebP: RIFF....WEBP
    if bytes.len() >= 16 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        let (width, height) = parse_webp_dimensions(bytes);
        return Some(ImageInspection {
            format: "WEBP",
            mime_type: "image/webp",
            width,
            height,
        });
    }

    // GIF: GIF87a / GIF89a
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        let w = u16::from_le_bytes([bytes[6], bytes[7]]) as u32;
        let h = u16::from_le_bytes([bytes[8], bytes[9]]) as u32;
        return Some(ImageInspection {
            format: "GIF",
            mime_type: "image/gif",
            width: (w > 0).then_some(w),
            height: (h > 0).then_some(h),
        });
    }

    None
}

fn parse_jpeg_dimensions(bytes: &[u8]) -> (Option<u32>, Option<u32>) {
    let mut i = 2;
    while i + 9 < bytes.len() {
        if bytes[i] != 0xFF {
            i += 1;
            continue;
        }
        while i < bytes.len() && bytes[i] == 0xFF {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let marker = bytes[i];
        i += 1;
        if marker == 0xD9 || marker == 0xDA {
            break;
        }
        if marker == 0x00 || (0xD0..=0xD8).contains(&marker) {
            continue;
        }
        if i + 2 > bytes.len() {
            break;
        }
        let seg_len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
        if seg_len < 2 || i + seg_len > bytes.len() {
            break;
        }
        if matches!(
            marker,
            0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF
        ) && seg_len >= 7
        {
            let h = u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]) as u32;
            let w = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
            if w > 0 && h > 0 {
                return (Some(w), Some(h));
            }
        }
        i += seg_len;
    }
    (None, None)
}

fn parse_webp_dimensions(bytes: &[u8]) -> (Option<u32>, Option<u32>) {
    if bytes.len() < 30 {
        return (None, None);
    }
    let chunk = &bytes[12..16];
    if chunk == b"VP8 " && bytes.len() >= 30 {
        let w = (u16::from_le_bytes([bytes[26], bytes[27]]) & 0x3FFF) as u32;
        let h = (u16::from_le_bytes([bytes[28], bytes[29]]) & 0x3FFF) as u32;
        if w > 0 && h > 0 {
            return (Some(w), Some(h));
        }
    } else if chunk == b"VP8L" && bytes.len() >= 25 && bytes[20] == 0x2F {
        let b0 = bytes[21] as u32;
        let b1 = bytes[22] as u32;
        let b2 = bytes[23] as u32;
        let b3 = bytes[24] as u32;
        let w = (b0 | ((b1 & 0x3F) << 8)) + 1;
        let h = (((b1 & 0xC0) >> 6) | (b2 << 2) | ((b3 & 0x0F) << 10)) + 1;
        return (Some(w), Some(h));
    } else if chunk == b"VP8X" && bytes.len() >= 30 {
        let w = (bytes[24] as u32 | ((bytes[25] as u32) << 8) | ((bytes[26] as u32) << 16)) + 1;
        let h = (bytes[27] as u32 | ((bytes[28] as u32) << 8) | ((bytes[29] as u32) << 16)) + 1;
        return (Some(w), Some(h));
    }
    (None, None)
}

/// Inspect raw audio bytes for genuine MP3, WAV, Opus/Ogg, FLAC, AAC, or M4A containers.
pub fn inspect_audio_bytes(bytes: &[u8], content_type: Option<&str>) -> Option<AudioInspection> {
    if bytes.len() < 12 {
        return None;
    }

    // WAV: RIFF....WAVE
    if &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        return Some(AudioInspection {
            format: "WAV",
            mime_type: "audio/wav",
        });
    }

    // FLAC: fLaC
    if bytes.starts_with(b"fLaC") {
        return Some(AudioInspection {
            format: "FLAC",
            mime_type: "audio/flac",
        });
    }

    // Ogg / Opus: OggS
    if bytes.starts_with(b"OggS") {
        let head_window = &bytes[..bytes.len().min(96)];
        let is_opus = head_window.windows(8).any(|w| w == b"OpusHead");
        return Some(if is_opus {
            AudioInspection {
                format: "OPUS",
                mime_type: "audio/ogg",
            }
        } else {
            AudioInspection {
                format: "OGG",
                mime_type: "audio/ogg",
            }
        });
    }

    // M4A / MP4 container: ....ftyp
    if &bytes[4..8] == b"ftyp" {
        return Some(AudioInspection {
            format: "M4A",
            mime_type: "audio/mp4",
        });
    }

    // ADTS AAC: FF F1 or FF F9 (syncword 0xFFF, layer == 00)
    if bytes[0] == 0xFF && (bytes[1] & 0xF6) == 0xF0 {
        return Some(AudioInspection {
            format: "AAC",
            mime_type: "audio/aac",
        });
    }

    // MP3: ID3v2 tag or MPEG frame sync (0xFFE0 mask, layer != 00, bitrate != 0xF)
    if bytes.starts_with(b"ID3")
        || (bytes[0] == 0xFF
            && (bytes[1] & 0xE0) == 0xE0
            && (bytes[1] & 0x06) != 0
            && (bytes[2] & 0xF0) != 0xF0)
    {
        return Some(AudioInspection {
            format: "MP3",
            mime_type: "audio/mpeg",
        });
    }

    // Fallback when upstream explicitly declares an `audio/*` Content-Type and the
    // payload is non-textual binary (e.g. headerless Opus/AAC stream chunks).
    if let Some(ct) = content_type {
        let lower = ct.trim().to_ascii_lowercase();
        let trimmed_ascii = bytes
            .iter()
            .copied()
            .find(|b| !b.is_ascii_whitespace())
            .unwrap_or(0);
        let looks_textual = matches!(trimmed_ascii, b'{' | b'[' | b'<');
        if !looks_textual && bytes.len() >= 32 && lower.starts_with("audio/") {
            if lower.contains("mpeg") || lower.contains("mp3") {
                return Some(AudioInspection {
                    format: "MP3",
                    mime_type: "audio/mpeg",
                });
            }
            if lower.contains("wav") {
                return Some(AudioInspection {
                    format: "WAV",
                    mime_type: "audio/wav",
                });
            }
            if lower.contains("opus") || lower.contains("ogg") {
                return Some(AudioInspection {
                    format: "OPUS",
                    mime_type: "audio/ogg",
                });
            }
            if lower.contains("aac") {
                return Some(AudioInspection {
                    format: "AAC",
                    mime_type: "audio/aac",
                });
            }
            if lower.contains("flac") {
                return Some(AudioInspection {
                    format: "FLAC",
                    mime_type: "audio/flac",
                });
            }
        }
    }

    None
}

/// Wrap raw signed 16-bit little-endian PCM samples (such as Gemini `audio/L16;rate=24000`)
/// into a standard 44-byte RIFF WAV container so HTML5 `<audio>` can play it directly.
pub fn wrap_pcm16le_as_wav(pcm: &[u8], sample_rate: u32, channels: u16) -> Vec<u8> {
    let bits_per_sample: u16 = 16;
    let block_align: u16 = channels.saturating_mul(bits_per_sample / 8);
    let byte_rate: u32 = sample_rate.saturating_mul(block_align as u32);
    let data_len = pcm.len() as u32;
    let riff_len = 36u32.saturating_add(data_len);

    let mut out = Vec::with_capacity(44 + pcm.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_len.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes()); // PCM fmt chunk size
    out.extend_from_slice(&1u16.to_le_bytes()); // AudioFormat = 1 (PCM)
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&bits_per_sample.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    out.extend_from_slice(pcm);
    out
}

fn parse_pcm_sample_rate(mime: &str) -> u32 {
    for part in mime.split(';') {
        if let Some((k, v)) = part.trim().split_once('=') {
            if k.trim().eq_ignore_ascii_case("rate") {
                if let Ok(rate) = v.trim().parse::<u32>() {
                    if (4000..=192_000).contains(&rate) {
                        return rate;
                    }
                }
            }
        }
    }
    24_000
}

fn decode_base64_flexible(raw: &str) -> Option<Vec<u8>> {
    let trimmed = raw.trim();
    let payload = if let Some((_, b64)) = trimmed.split_once(";base64,") {
        b64.trim()
    } else {
        trimmed
    };
    let compact: String = payload
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    if compact.is_empty() {
        return None;
    }
    base64::engine::general_purpose::STANDARD
        .decode(&compact)
        .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(&compact))
        .ok()
}

/// Replace huge base64 fields in JSON responses with readable byte summaries
/// before persisting to SQLite or rendering in `HttpExchangeViewer` (`<= 64 KiB`).
fn summarize_media_json(val: &Value, depth: usize) -> Value {
    if depth > 8 {
        return json!("…");
    }
    match val {
        Value::String(s) if s.len() > 512 => {
            if s.starts_with("data:") {
                let prefix = s.split(',').next().unwrap_or("data:media");
                Value::String(format!("<{prefix}, {} chars>", s.len()))
            } else {
                Value::String(format!("<base64/blob: {} chars>", s.len()))
            }
        }
        Value::Array(arr) => Value::Array(
            arr.iter()
                .take(16)
                .map(|v| summarize_media_json(v, depth + 1))
                .collect(),
        ),
        Value::Object(map) => {
            let mut next = serde_json::Map::with_capacity(map.len());
            for (k, v) in map {
                next.insert(k.clone(), summarize_media_json(v, depth + 1));
            }
            Value::Object(next)
        }
        other => other.clone(),
    }
}

#[derive(Debug)]
enum ExtractedImageSource {
    Bytes(Vec<u8>),
    ExternalUrl(String),
}

#[derive(Debug)]
struct ExtractedImageEnvelope {
    source: ExtractedImageSource,
    revised_prompt: Option<String>,
    returned_model: Option<String>,
}

fn extract_image_from_json(val: &Value) -> Option<ExtractedImageEnvelope> {
    let returned_model = val
        .get("model")
        .or_else(|| val.get("modelVersion"))
        .and_then(Value::as_str)
        .map(str::to_string);

    // 1. OpenAI `/v1/images/generations`: `data[0].b64_json` or `data[0].url`
    if let Some(first) = val
        .get("data")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
    {
        let revised_prompt = first
            .get("revised_prompt")
            .or_else(|| first.get("revisedPrompt"))
            .and_then(Value::as_str)
            .map(str::to_string);
        if let Some(b64) = first
            .get("b64_json")
            .or_else(|| first.get("b64"))
            .or_else(|| first.get("image"))
            .and_then(Value::as_str)
        {
            if let Some(bytes) = decode_base64_flexible(b64) {
                return Some(ExtractedImageEnvelope {
                    source: ExtractedImageSource::Bytes(bytes),
                    revised_prompt,
                    returned_model,
                });
            }
        }
        if let Some(url) = first.get("url").and_then(Value::as_str) {
            let trimmed = url.trim();
            if trimmed.starts_with("data:image/") {
                if let Some(bytes) = decode_base64_flexible(trimmed) {
                    return Some(ExtractedImageEnvelope {
                        source: ExtractedImageSource::Bytes(bytes),
                        revised_prompt,
                        returned_model,
                    });
                }
            } else if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
                return Some(ExtractedImageEnvelope {
                    source: ExtractedImageSource::ExternalUrl(trimmed.to_string()),
                    revised_prompt,
                    returned_model,
                });
            }
        }
    }

    // 2. Google Imagen `:predict` (`predictions[0].bytesBase64Encoded`) or `:generateImages`
    if let Some(b64) = val
        .pointer("/predictions/0/bytesBase64Encoded")
        .or_else(|| val.pointer("/generatedImages/0/image/imageBytes"))
        .or_else(|| val.get("b64_json"))
        .and_then(Value::as_str)
    {
        if let Some(bytes) = decode_base64_flexible(b64) {
            return Some(ExtractedImageEnvelope {
                source: ExtractedImageSource::Bytes(bytes),
                revised_prompt: None,
                returned_model,
            });
        }
    }

    // 3. Top-level `images` array (SiliconFlow / Fal / custom OpenAI relays)
    if let Some(first_img) = val
        .get("images")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
    {
        if let Some(s) = first_img.as_str() {
            let trimmed = s.trim();
            if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
                return Some(ExtractedImageEnvelope {
                    source: ExtractedImageSource::ExternalUrl(trimmed.to_string()),
                    revised_prompt: None,
                    returned_model,
                });
            }
            if let Some(bytes) = decode_base64_flexible(trimmed) {
                return Some(ExtractedImageEnvelope {
                    source: ExtractedImageSource::Bytes(bytes),
                    revised_prompt: None,
                    returned_model,
                });
            }
        } else if let Some(url) = first_img
            .get("url")
            .or_else(|| first_img.pointer("/image_url/url"))
            .and_then(Value::as_str)
        {
            if let Some(env) = parse_url_or_data_uri_image(url, None, returned_model.clone()) {
                return Some(env);
            }
        } else if let Some(b64) = first_img.get("b64_json").and_then(Value::as_str) {
            if let Some(bytes) = decode_base64_flexible(b64) {
                return Some(ExtractedImageEnvelope {
                    source: ExtractedImageSource::Bytes(bytes),
                    revised_prompt: None,
                    returned_model,
                });
            }
        }
    }

    // 4. Google Gemini `:generateContent` (`candidates[0].content.parts[*].inlineData`)
    if let Some(parts) = val
        .pointer("/candidates/0/content/parts")
        .and_then(Value::as_array)
    {
        let mut text_caption: Option<String> = None;
        for part in parts {
            if let Some(t) = part.get("text").and_then(Value::as_str) {
                if !t.trim().is_empty() && text_caption.is_none() {
                    text_caption = Some(t.trim().to_string());
                }
            }
            let inline = part.get("inlineData").or_else(|| part.get("inline_data"));
            if let Some(inline) = inline {
                if let Some(b64) = inline.get("data").and_then(Value::as_str) {
                    if let Some(bytes) = decode_base64_flexible(b64) {
                        if inspect_image_bytes(&bytes).is_some() {
                            return Some(ExtractedImageEnvelope {
                                source: ExtractedImageSource::Bytes(bytes),
                                revised_prompt: text_caption,
                                returned_model,
                            });
                        }
                    }
                }
            }
        }
    }

    // 5. OpenRouter / Chat-Image `/v1/chat/completions`
    if let Some(msg) = val.pointer("/choices/0/message") {
        let text_content = msg.get("content").and_then(Value::as_str).map(str::trim);
        // 5a. OpenRouter `message.images[0].image_url.url`
        if let Some(img_url) = msg
            .pointer("/images/0/image_url/url")
            .or_else(|| msg.pointer("/images/0/url"))
            .and_then(Value::as_str)
        {
            let caption = text_content
                .filter(|s| !s.is_empty() && !s.starts_with("!["))
                .map(str::to_string);
            if let Some(env) = parse_url_or_data_uri_image(img_url, caption, returned_model.clone())
            {
                return Some(env);
            }
        }

        // 5b. Multipart array `message.content[*]`
        if let Some(parts) = msg.get("content").and_then(Value::as_array) {
            for part in parts {
                if let Some(u) = part
                    .pointer("/image_url/url")
                    .or_else(|| part.get("url"))
                    .and_then(Value::as_str)
                {
                    if let Some(env) = parse_url_or_data_uri_image(u, None, returned_model.clone())
                    {
                        return Some(env);
                    }
                }
            }
        }

        // 5c. Markdown `![...](data:image/... | https://...)` or inline data URI in string content
        if let Some(content) = text_content {
            if let Some(extracted) = extract_image_from_markdown_or_text(content) {
                if let Some(env) = parse_url_or_data_uri_image(&extracted, None, returned_model) {
                    return Some(env);
                }
            }
        }
    }

    None
}

fn parse_url_or_data_uri_image(
    raw: &str,
    revised_prompt: Option<String>,
    returned_model: Option<String>,
) -> Option<ExtractedImageEnvelope> {
    let trimmed = raw.trim();
    if trimmed.starts_with("data:image/") {
        let bytes = decode_base64_flexible(trimmed)?;
        Some(ExtractedImageEnvelope {
            source: ExtractedImageSource::Bytes(bytes),
            revised_prompt,
            returned_model,
        })
    } else if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        Some(ExtractedImageEnvelope {
            source: ExtractedImageSource::ExternalUrl(trimmed.to_string()),
            revised_prompt,
            returned_model,
        })
    } else {
        None
    }
}

fn extract_image_from_markdown_or_text(text: &str) -> Option<String> {
    if let Some(idx) = text.find("data:image/") {
        let rest = &text[idx..];
        let end = rest
            .find(|c: char| c.is_whitespace() || matches!(c, ')' | '"' | '\'' | '>'))
            .unwrap_or(rest.len());
        return Some(rest[..end].to_string());
    }
    if let Some(bang) = text.find("![") {
        let after = &text[bang..];
        if let Some(open_paren) = after.find("](") {
            let url_rest = &after[open_paren + 2..];
            if let Some(close_paren) = url_rest.find(')') {
                let candidate = url_rest[..close_paren]
                    .split_whitespace()
                    .next()
                    .unwrap_or("");
                if candidate.starts_with("http://") || candidate.starts_with("https://") {
                    return Some(candidate.to_string());
                }
            }
        }
    }
    None
}

fn is_disallowed_ssrf_image_target(image_url: &str, endpoint_base_url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(image_url) else {
        return true;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return true;
    }
    let Some(img_host) = parsed.host_str() else {
        return true;
    };
    let lower_host = img_host.to_ascii_lowercase();
    // Always block cloud instance metadata link-local addresses (`169.254.0.0/16`, `fe80::`)
    if lower_host.starts_with("169.254.")
        || lower_host == "0.0.0.0"
        || lower_host == "::"
        || lower_host == "[::]"
        || lower_host.starts_with("fe80:")
        || lower_host.starts_with("[fe80:")
    {
        return true;
    }
    let base_is_local = extract_host(endpoint_base_url)
        .as_deref()
        .is_some_and(is_loopback_or_lan_host);
    !base_is_local && is_loopback_or_lan_host(&lower_host)
}

/// Fetch an external image URL returned by `data[0].url` without attaching any
/// API credentials, enforcing SSRF host checks and the 16 MiB media cap.
async fn fetch_external_image_bytes(
    http: &reqwest::Client,
    image_url: &str,
    endpoint_base_url: &str,
    cancel: &mut watch::Receiver<bool>,
) -> std::result::Result<Vec<u8>, (ProbeErrorCategory, String)> {
    if is_disallowed_ssrf_image_target(image_url, endpoint_base_url) {
        return Err((
            ProbeErrorCategory::RedirectBlocked,
            "blocked unsafe or private image URL returned by upstream".into(),
        ));
    }

    let req = http
        .get(image_url)
        .header("accept", "image/*, */*;q=0.8")
        .send();

    let resp = tokio::select! {
        _ = cancel.changed() => {
            return Err((ProbeErrorCategory::Cancelled, "cancelled".into()));
        }
        res = req => match res {
            Ok(r) => r,
            Err(err) => {
                return Err((
                    classify_reqwest_error(&err),
                    format!("failed to download generated image URL: {}", format_reqwest_error(err, None)),
                ));
            }
        }
    };

    let code = resp.status().as_u16();
    if !(200..300).contains(&code) {
        return Err((
            ProbeErrorCategory::UpstreamError,
            format!("generated image URL returned HTTP {code}"),
        ));
    }

    read_bounded_bytes(resp, MAX_MEDIA_BYTES, true, Some(cancel)).await
}

fn is_chat_first_image_endpoint(base: &str, model_id: &str) -> bool {
    let lower_base = base.to_ascii_lowercase();
    if lower_base.contains("openrouter.ai") {
        return true;
    }
    let lower_model = model_id.trim().to_ascii_lowercase();
    let tail = lower_model
        .rsplit_once('/')
        .map(|(_, t)| t)
        .unwrap_or(&lower_model);
    tail.starts_with("gpt-4o-image")
        || tail.starts_with("sora_image")
        || tail.starts_with("sora-image")
}

#[derive(Debug)]
struct RawImageOutcome {
    bytes: Vec<u8>,
    inspection: ImageInspection,
    revised_prompt: Option<String>,
    returned_model: Option<String>,
    ttft_ms: Option<u64>,
    total_ms: u64,
    http_status: u16,
    endpoint_url: String,
    response_headers: BTreeMap<String, String>,
    request_url: String,
    request_headers: BTreeMap<String, String>,
    request_body: Option<String>,
    response_body: Option<String>,
}

#[derive(Debug)]
struct MediaAttemptFailure {
    http_status: Option<u16>,
    category: ProbeErrorCategory,
    detail: String,
    response_headers: BTreeMap<String, String>,
    request_url: String,
    request_headers: BTreeMap<String, String>,
    request_body: Option<String>,
    response_body: Option<String>,
}

#[allow(clippy::too_many_arguments, clippy::result_large_err)]
async fn send_json_and_extract_image(
    http: &reqwest::Client,
    endpoint_base_url: &str,
    url: &str,
    auth_protocol: ProtocolKind,
    secret: Option<&SecretString>,
    client_identity: Option<&str>,
    payload: &Value,
    gemini_query_key_fallback: bool,
    cancel: &mut watch::Receiver<bool>,
    started: Instant,
) -> std::result::Result<RawImageOutcome, MediaAttemptFailure> {
    if *cancel.borrow() {
        return Err(MediaAttemptFailure {
            http_status: None,
            category: ProbeErrorCategory::Cancelled,
            detail: "cancelled".into(),
            response_headers: BTreeMap::new(),
            request_url: format!("POST {}", scrub_secret(url, secret)),
            request_headers: BTreeMap::new(),
            request_body: None,
            response_body: None,
        });
    }

    let mut target_url = url.to_string();
    if gemini_query_key_fallback && auth_protocol == ProtocolKind::GeminiNative {
        if let Some(s) = secret.filter(|s| !s.is_empty()) {
            if let Ok(mut parsed) = reqwest::Url::parse(&target_url) {
                parsed.query_pairs_mut().append_pair("key", s.expose());
                target_url = parsed.to_string();
            }
        }
    }

    let clean_endpoint_url = scrub_secret(&target_url, secret);
    let sanitized_request_url = format!("POST {clean_endpoint_url}");
    let sanitized_request_headers = collect_sanitized_request_headers(
        auth_protocol,
        secret,
        client_identity,
        gemini_query_key_fallback,
    );
    let sanitized_request_body = serde_json::to_string_pretty(payload)
        .ok()
        .map(|s| scrub_secret(&s, secret));

    let rb = apply_client_identity(
        if gemini_query_key_fallback && auth_protocol == ProtocolKind::GeminiNative {
            http.post(&target_url)
                .header("content-type", "application/json")
                .header("accept", "application/json, image/*")
                .header("accept-encoding", "identity")
                .header("cache-control", "no-store")
                .json(payload)
        } else {
            apply_protocol_auth(
                http.post(&target_url)
                    .header("content-type", "application/json")
                    .header("accept", "application/json, image/*"),
                auth_protocol,
                secret,
            )
            .json(payload)
        },
        client_identity,
    );

    let resp = tokio::select! {
        _ = cancel.changed() => {
            return Err(MediaAttemptFailure {
                http_status: None,
                category: ProbeErrorCategory::Cancelled,
                detail: "cancelled".into(),
                response_headers: BTreeMap::new(),
                request_url: sanitized_request_url,
                request_headers: sanitized_request_headers,
                request_body: sanitized_request_body,
                response_body: None,
            });
        }
        res = rb.send() => match res {
            Ok(r) => r,
            Err(err) => {
                return Err(MediaAttemptFailure {
                    http_status: None,
                    category: classify_reqwest_error(&err),
                    detail: format_reqwest_error(err, secret),
                    response_headers: BTreeMap::new(),
                    request_url: sanitized_request_url,
                    request_headers: sanitized_request_headers,
                    request_body: sanitized_request_body,
                    response_body: None,
                });
            }
        }
    };

    let status_code = resp.status().as_u16();
    let headers: HeaderMap = resp.headers().clone();
    let content_type = headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let sanitized_headers = collect_sanitized_headers(&headers, secret);

    if !(200..300).contains(&status_code) {
        let body_bytes = read_bounded_bytes(resp, MAX_ERROR_BODY_BYTES, false, Some(cancel))
            .await
            .unwrap_or_default();
        let body_text = String::from_utf8_lossy(&body_bytes);
        let category = classify_http_error(status_code, &headers, &body_text);
        let detail = scrub_secret(
            &extract_concise_error_detail(&body_text, Some(status_code)),
            secret,
        );
        let sanitized_response_body =
            (!body_text.trim().is_empty()).then(|| scrub_secret(&body_text, secret));
        return Err(MediaAttemptFailure {
            http_status: Some(status_code),
            category,
            detail,
            response_headers: sanitized_headers,
            request_url: sanitized_request_url,
            request_headers: sanitized_request_headers,
            request_body: sanitized_request_body,
            response_body: sanitized_response_body,
        });
    }

    let ttft_ms = Some(started.elapsed().as_millis() as u64);
    let raw_bytes = match read_bounded_bytes(resp, MAX_MEDIA_BYTES, true, Some(cancel)).await {
        Ok(b) => b,
        Err((cat, msg)) => {
            return Err(MediaAttemptFailure {
                http_status: Some(status_code),
                category: cat,
                detail: scrub_secret(&msg, secret),
                response_headers: sanitized_headers,
                request_url: sanitized_request_url,
                request_headers: sanitized_request_headers,
                request_body: sanitized_request_body,
                response_body: None,
            });
        }
    };

    // Case A: Direct binary image response (`Content-Type: image/*` or raw magic bytes)
    if let Some(inspection) = inspect_image_bytes(&raw_bytes) {
        let total_ms = started.elapsed().as_millis() as u64;
        return Ok(RawImageOutcome {
            response_body: Some(format!(
                "[binary {} payload: {} bytes]",
                inspection.mime_type,
                raw_bytes.len()
            )),
            bytes: raw_bytes,
            inspection,
            revised_prompt: None,
            returned_model: None,
            ttft_ms,
            total_ms,
            http_status: status_code,
            endpoint_url: clean_endpoint_url,
            response_headers: sanitized_headers,
            request_url: sanitized_request_url,
            request_headers: sanitized_request_headers,
            request_body: sanitized_request_body,
        });
    }

    // Case B: JSON envelope
    let raw_text = String::from_utf8_lossy(&raw_bytes);
    if looks_like_html(Some(&content_type), &raw_text) {
        return Err(MediaAttemptFailure {
            http_status: Some(status_code),
            category: ProbeErrorCategory::NonJsonHtml,
            detail: "HTTP 200 returned HTML instead of image response".into(),
            response_headers: sanitized_headers,
            request_url: sanitized_request_url,
            request_headers: sanitized_request_headers,
            request_body: sanitized_request_body,
            response_body: Some(truncate_chars(&scrub_secret(&raw_text, secret), 4096)),
        });
    }

    let val: Value = match serde_json::from_str(raw_text.trim()) {
        Ok(v) => v,
        Err(_) => {
            return Err(MediaAttemptFailure {
                http_status: Some(status_code),
                category: ProbeErrorCategory::NonJsonHtml,
                detail: "HTTP 200 returned neither valid image bytes nor JSON".into(),
                response_headers: sanitized_headers,
                request_url: sanitized_request_url,
                request_headers: sanitized_request_headers,
                request_body: sanitized_request_body,
                response_body: Some(truncate_chars(&scrub_secret(&raw_text, secret), 4096)),
            });
        }
    };

    let summarized_body = serde_json::to_string_pretty(&summarize_media_json(&val, 0))
        .ok()
        .map(|s| scrub_secret(&s, secret));

    if let Some(err_obj) = val.get("error") {
        if !err_obj.is_null() {
            let detail = scrub_secret(
                &extract_concise_error_detail(&raw_text, Some(status_code)),
                secret,
            );
            let cat = classify_http_error(400, &headers, &raw_text);
            return Err(MediaAttemptFailure {
                http_status: Some(status_code),
                category: cat,
                detail,
                response_headers: sanitized_headers,
                request_url: sanitized_request_url,
                request_headers: sanitized_request_headers,
                request_body: sanitized_request_body,
                response_body: summarized_body,
            });
        }
    }

    let Some(envelope) = extract_image_from_json(&val) else {
        return Err(MediaAttemptFailure {
            http_status: Some(status_code),
            category: ProbeErrorCategory::UpstreamError,
            detail: "HTTP 200 JSON did not contain any generated image data or URL".into(),
            response_headers: sanitized_headers,
            request_url: sanitized_request_url,
            request_headers: sanitized_request_headers,
            request_body: sanitized_request_body,
            response_body: summarized_body,
        });
    };

    let img_bytes = match envelope.source {
        ExtractedImageSource::Bytes(b) => b,
        ExtractedImageSource::ExternalUrl(img_url) => {
            match fetch_external_image_bytes(http, &img_url, endpoint_base_url, cancel).await {
                Ok(b) => b,
                Err((cat, msg)) => {
                    return Err(MediaAttemptFailure {
                        http_status: Some(status_code),
                        category: cat,
                        detail: scrub_secret(&msg, secret),
                        response_headers: sanitized_headers,
                        request_url: sanitized_request_url,
                        request_headers: sanitized_request_headers,
                        request_body: sanitized_request_body,
                        response_body: summarized_body,
                    });
                }
            }
        }
    };

    let Some(inspection) = inspect_image_bytes(&img_bytes) else {
        return Err(MediaAttemptFailure {
            http_status: Some(status_code),
            category: ProbeErrorCategory::UpstreamError,
            detail: format!(
                "decoded image payload ({} bytes) does not have a valid PNG/JPEG/WebP/GIF header",
                img_bytes.len()
            ),
            response_headers: sanitized_headers,
            request_url: sanitized_request_url,
            request_headers: sanitized_request_headers,
            request_body: sanitized_request_body,
            response_body: summarized_body,
        });
    };

    let total_ms = started.elapsed().as_millis() as u64;
    Ok(RawImageOutcome {
        bytes: img_bytes,
        inspection,
        revised_prompt: envelope.revised_prompt,
        returned_model: envelope.returned_model,
        ttft_ms,
        total_ms,
        http_status: status_code,
        endpoint_url: clean_endpoint_url,
        response_headers: sanitized_headers,
        request_url: sanitized_request_url,
        request_headers: sanitized_request_headers,
        request_body: sanitized_request_body,
        response_body: summarized_body,
    })
}

#[allow(clippy::too_many_arguments, clippy::result_large_err)]
async fn execute_image_generation_flow(
    http: &reqwest::Client,
    base: &str,
    raw_url_mode: bool,
    secret: Option<&SecretString>,
    client_identity: Option<&str>,
    protocol: ProtocolKind,
    model_id: &str,
    prompt: &str,
    size: Option<&str>,
    cancel: &mut watch::Receiver<bool>,
    started: Instant,
) -> std::result::Result<RawImageOutcome, MediaAttemptFailure> {
    let clean_size = size
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "auto");

    if protocol == ProtocolKind::GeminiNative {
        let lower_model = clean_gemini_model_id(model_id).to_ascii_lowercase();
        let is_imagen = lower_model.starts_with("imagen");

        if is_imagen {
            let predict_url =
                build_gemini_model_action_url(base, raw_url_mode, model_id, "predict");
            let payload = json!({
                "instances": [{ "prompt": prompt }],
                "parameters": { "sampleCount": 1 }
            });
            let mut res = send_json_and_extract_image(
                http,
                base,
                &predict_url,
                ProtocolKind::GeminiNative,
                secret,
                client_identity,
                &payload,
                false,
                cancel,
                started,
            )
            .await;
            if let Err(ref fail) = res {
                if matches!(fail.http_status, Some(401 | 403))
                    && secret.is_some_and(|s| !s.is_empty())
                    && !*cancel.borrow()
                {
                    res = send_json_and_extract_image(
                        http,
                        base,
                        &predict_url,
                        ProtocolKind::GeminiNative,
                        secret,
                        client_identity,
                        &payload,
                        true,
                        cancel,
                        started,
                    )
                    .await;
                }
            }
            return res;
        }

        // Gemini multimodal image generation (`gemini-*-image*`)
        let gen_url =
            build_gemini_model_action_url(base, raw_url_mode, model_id, "generateContent");
        let payload = json!({
            "contents": [{ "role": "user", "parts": [{ "text": prompt }] }],
            "generationConfig": {
                "responseModalities": ["TEXT", "IMAGE"]
            }
        });
        let mut res = send_json_and_extract_image(
            http,
            base,
            &gen_url,
            ProtocolKind::GeminiNative,
            secret,
            client_identity,
            &payload,
            false,
            cancel,
            started,
        )
        .await;
        if let Err(ref fail) = res {
            if matches!(fail.http_status, Some(401 | 403))
                && secret.is_some_and(|s| !s.is_empty())
                && !*cancel.borrow()
            {
                res = send_json_and_extract_image(
                    http,
                    base,
                    &gen_url,
                    ProtocolKind::GeminiNative,
                    secret,
                    client_identity,
                    &payload,
                    true,
                    cancel,
                    started,
                )
                .await;
            }
        }
        return res;
    }

    // OpenAI-compatible relays: `/v1/images/generations` and `/v1/chat/completions` always
    // authenticate with `Authorization: Bearer <key>`.
    let images_url = build_images_generations_url(base, raw_url_mode);
    let chat_url = build_protocol_endpoint_url(
        base,
        raw_url_mode,
        ProtocolKind::OpenAiChat,
        model_id,
        false,
    );

    if is_chat_first_image_endpoint(base, model_id) && !raw_url_mode {
        let chat_payload = json!({
            "model": model_id,
            "messages": [{ "role": "user", "content": prompt }],
            "modalities": ["image", "text"],
            "stream": false
        });
        let first = send_json_and_extract_image(
            http,
            base,
            &chat_url,
            ProtocolKind::OpenAiChat,
            secret,
            client_identity,
            &chat_payload,
            false,
            cancel,
            started,
        )
        .await;
        match first {
            Ok(ok) => return Ok(ok),
            Err(fail) => {
                // Retry without `modalities` if relay rejected unknown param
                if fail.http_status == Some(400)
                    && fail.detail.to_ascii_lowercase().contains("modalities")
                    && !*cancel.borrow()
                {
                    let plain_chat = json!({
                        "model": model_id,
                        "messages": [{ "role": "user", "content": prompt }],
                        "stream": false
                    });
                    if let Ok(ok) = send_json_and_extract_image(
                        http,
                        base,
                        &chat_url,
                        ProtocolKind::OpenAiChat,
                        secret,
                        client_identity,
                        &plain_chat,
                        false,
                        cancel,
                        started,
                    )
                    .await
                    {
                        return Ok(ok);
                    }
                }
                if !matches!(fail.http_status, Some(400 | 404 | 405 | 501)) || *cancel.borrow() {
                    return Err(fail);
                }
            }
        }
    }

    let mut payload = json!({
        "model": model_id,
        "prompt": prompt,
        "n": 1,
    });
    if let Some(sz) = clean_size {
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("size".into(), json!(sz));
        }
    }

    let first = send_json_and_extract_image(
        http,
        base,
        &images_url,
        ProtocolKind::OpenAiChat,
        secret,
        client_identity,
        &payload,
        false,
        cancel,
        started,
    )
    .await;

    let Err(first_fail) = first else {
        return first;
    };

    if *cancel.borrow() {
        return Err(first_fail);
    }

    // Retry 1: Some strict relays require explicit `size: "1024x1024"` when omitted
    let err_lower = first_fail.detail.to_ascii_lowercase();
    if matches!(first_fail.http_status, Some(400 | 422))
        && clean_size.is_none()
        && err_lower.contains("size")
    {
        let with_size = json!({
            "model": model_id,
            "prompt": prompt,
            "n": 1,
            "size": "1024x1024"
        });
        if let Ok(ok) = send_json_and_extract_image(
            http,
            base,
            &images_url,
            ProtocolKind::OpenAiChat,
            secret,
            client_identity,
            &with_size,
            false,
            cancel,
            started,
        )
        .await
        {
            return Ok(ok);
        }
    }

    // Fallback: If `/v1/images/generations` returned 404/405/400 indicating a chat-only
    // image channel (e.g. `gemini-2.5-flash-image` on a chat relay), try `/v1/chat/completions`.
    if !raw_url_mode
        && matches!(first_fail.http_status, Some(400 | 404 | 405 | 501))
        && !matches!(
            first_fail.category,
            ProbeErrorCategory::AuthInvalid
                | ProbeErrorCategory::PermissionOrQuota
                | ProbeErrorCategory::RateLimited
                | ProbeErrorCategory::WafBlocked
        )
        && (first_fail.http_status == Some(404)
            || first_fail.http_status == Some(405)
            || err_lower.contains("chat")
            || err_lower.contains("endpoint")
            || model_id.to_ascii_lowercase().contains("gemini"))
    {
        let chat_payload = json!({
            "model": model_id,
            "messages": [{ "role": "user", "content": prompt }],
            "modalities": ["image", "text"],
            "stream": false
        });
        if let Ok(ok) = send_json_and_extract_image(
            http,
            base,
            &chat_url,
            ProtocolKind::OpenAiChat,
            secret,
            client_identity,
            &chat_payload,
            false,
            cancel,
            started,
        )
        .await
        {
            return Ok(ok);
        }
    }

    Err(first_fail)
}

/// Probe an Image Generation model, returning a standard [`ProbeModelResult`].
pub(crate) async fn probe_image_model(
    http: &reqwest::Client,
    base: &str,
    req: &ProbeModelRequest,
    cancel: &mut watch::Receiver<bool>,
    started: Instant,
) -> ProbeModelResult {
    let prompt = match req.profile {
        ProbeProfile::Custom => req
            .custom_prompt
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_IMAGE_PROBE_PROMPT),
        _ => DEFAULT_IMAGE_PROBE_PROMPT,
    };

    match execute_image_generation_flow(
        http,
        base,
        req.raw_url_mode,
        req.secret.as_ref(),
        req.client_identity.as_deref(),
        req.protocol,
        &req.model_id,
        prompt,
        None,
        cancel,
        started,
    )
    .await
    {
        Ok(ok) => {
            let dim_str = match (ok.inspection.width, ok.inspection.height) {
                (Some(w), Some(h)) => format!(" {w}×{h}"),
                _ => String::new(),
            };
            let size_str = format_byte_size(ok.bytes.len());
            let preview = format!("🎨 {}{dim_str} · {size_str}", ok.inspection.format);
            let mut full = format!(
                "Image generation verified: format={}{dim_str} ({}), size={} bytes",
                ok.inspection.format,
                ok.inspection.mime_type,
                ok.bytes.len()
            );
            if let Some(ref rev) = ok.revised_prompt {
                full.push_str(&format!("\nRevised prompt: {rev}"));
            }

            ProbeModelResult {
                model_id: req.model_id.clone(),
                protocol: req.protocol,
                status: ProbeModelStatus::Passed,
                ttft_ms: ok.ttft_ms,
                total_ms: ok.total_ms,
                output_tokens: None,
                input_tokens: None,
                cache_read_tokens: None,
                cache_creation_tokens: None,
                tokens_per_sec: None,
                reply_preview: Some(preview),
                full_reply: Some(full),
                returned_model: ok.returned_model,
                model_mismatch: false,
                repetition_warning: false,
                http_status: Some(ok.http_status),
                error_category: None,
                error_detail: None,
                suggested_protocol: None,
                retry_usage: None,
                active_probes: Vec::new(),
                response_headers: ok.response_headers,
                request_url: Some(ok.request_url),
                request_headers: ok.request_headers,
                request_body: ok.request_body,
                response_body: ok.response_body,
            }
        }
        Err(fail) => attach_exchange(
            failed_probe_result(
                &req.model_id,
                req.protocol,
                started,
                fail.http_status,
                fail.category,
                fail.detail,
                None,
                fail.response_headers,
            ),
            fail.request_url,
            fail.request_headers,
            fail.request_body,
            fail.response_body,
        ),
    }
}

/// Interactive Image Generation for the right-hand Playground drawer.
pub async fn generate_image(
    http: &reqwest::Client,
    req: GenerateImageRequest,
    mut cancel: watch::Receiver<bool>,
) -> Result<GenerateImageResult> {
    validate_http_url(&req.base_url)?;
    let prompt = req.prompt.trim();
    if prompt.is_empty() {
        return Err(Error::Config("image prompt cannot be empty".into()));
    }
    let base = normalize_base_url(&req.base_url, req.raw_url_mode);
    let started = Instant::now();

    let fut = execute_image_generation_flow(
        http,
        &base,
        req.raw_url_mode,
        req.secret.as_ref(),
        req.client_identity.as_deref(),
        req.protocol,
        &req.model_id,
        prompt,
        req.size.as_deref(),
        &mut cancel,
        started,
    );

    let ok = match tokio::time::timeout(IMAGE_PROBE_TOTAL_TIMEOUT, fut).await {
        Ok(Ok(res)) => res,
        Ok(Err(fail)) => {
            let prefix = fail
                .http_status
                .map(|c| format!("HTTP {c}: "))
                .unwrap_or_default();
            return Err(Error::Other(anyhow::anyhow!("{prefix}{}", fail.detail)));
        }
        Err(_) => {
            return Err(Error::Other(anyhow::anyhow!(
                "image generation timed out after {}s",
                IMAGE_PROBE_TOTAL_TIMEOUT.as_secs()
            )));
        }
    };

    let b64 = base64::engine::general_purpose::STANDARD.encode(&ok.bytes);
    let data_uri = format!("data:{};base64,{b64}", ok.inspection.mime_type);
    Ok(GenerateImageResult {
        data_uri,
        mime_type: ok.inspection.mime_type.to_string(),
        format: ok.inspection.format.to_string(),
        width: ok.inspection.width,
        height: ok.inspection.height,
        byte_length: ok.bytes.len(),
        revised_prompt: ok.revised_prompt,
        returned_model: ok.returned_model,
        total_ms: ok.total_ms,
        http_status: ok.http_status,
        endpoint_url: ok.endpoint_url,
    })
}

// ── Text-to-Speech (TTS) ────────────────────────────────────────────────────

#[derive(Debug)]
struct RawSpeechOutcome {
    bytes: Vec<u8>,
    inspection: AudioInspection,
    voice_used: String,
    ttft_ms: Option<u64>,
    total_ms: u64,
    http_status: u16,
    endpoint_url: String,
    response_headers: BTreeMap<String, String>,
    request_url: String,
    request_headers: BTreeMap<String, String>,
    request_body: Option<String>,
    response_body: Option<String>,
}

fn extract_audio_from_json(val: &Value) -> Option<(Vec<u8>, Option<String>)> {
    // Gemini `candidates[0].content.parts[*].inlineData`
    if let Some(parts) = val
        .pointer("/candidates/0/content/parts")
        .and_then(Value::as_array)
    {
        for part in parts {
            let inline = part.get("inlineData").or_else(|| part.get("inline_data"));
            if let Some(inline) = inline {
                if let Some(b64) = inline.get("data").and_then(Value::as_str) {
                    if let Some(bytes) = decode_base64_flexible(b64) {
                        let mime = inline
                            .get("mimeType")
                            .or_else(|| inline.get("mime_type"))
                            .and_then(Value::as_str)
                            .map(str::to_string);
                        return Some((bytes, mime));
                    }
                }
            }
        }
    }

    // OpenAI / custom JSON audio wrapper (`audio` or `choices[0].message.audio.data` or `data`)
    if let Some(b64) = val
        .pointer("/choices/0/message/audio/data")
        .or_else(|| val.pointer("/audio/data"))
        .or_else(|| val.get("audio").filter(|v| v.is_string()))
        .or_else(|| val.get("data").filter(|v| v.is_string()))
        .and_then(Value::as_str)
    {
        if let Some(bytes) = decode_base64_flexible(b64) {
            return Some((bytes, None));
        }
    }

    None
}

#[allow(clippy::too_many_arguments, clippy::result_large_err)]
async fn send_single_tts_attempt(
    http: &reqwest::Client,
    url: &str,
    auth_protocol: ProtocolKind,
    secret: Option<&SecretString>,
    client_identity: Option<&str>,
    payload: &Value,
    voice_used: &str,
    gemini_query_key_fallback: bool,
    cancel: &mut watch::Receiver<bool>,
    started: Instant,
) -> std::result::Result<RawSpeechOutcome, MediaAttemptFailure> {
    if *cancel.borrow() {
        return Err(MediaAttemptFailure {
            http_status: None,
            category: ProbeErrorCategory::Cancelled,
            detail: "cancelled".into(),
            response_headers: BTreeMap::new(),
            request_url: format!("POST {}", scrub_secret(url, secret)),
            request_headers: BTreeMap::new(),
            request_body: None,
            response_body: None,
        });
    }

    let mut target_url = url.to_string();
    if gemini_query_key_fallback && auth_protocol == ProtocolKind::GeminiNative {
        if let Some(s) = secret.filter(|s| !s.is_empty()) {
            if let Ok(mut parsed) = reqwest::Url::parse(&target_url) {
                parsed.query_pairs_mut().append_pair("key", s.expose());
                target_url = parsed.to_string();
            }
        }
    }

    let clean_endpoint_url = scrub_secret(&target_url, secret);
    let sanitized_request_url = format!("POST {clean_endpoint_url}");
    let sanitized_request_headers = collect_sanitized_request_headers(
        auth_protocol,
        secret,
        client_identity,
        gemini_query_key_fallback,
    );
    let sanitized_request_body = serde_json::to_string_pretty(payload)
        .ok()
        .map(|s| scrub_secret(&s, secret));

    let rb = apply_client_identity(
        if gemini_query_key_fallback && auth_protocol == ProtocolKind::GeminiNative {
            http.post(&target_url)
                .header("content-type", "application/json")
                .header("accept", "audio/*, application/json")
                .header("accept-encoding", "identity")
                .header("cache-control", "no-store")
                .json(payload)
        } else {
            apply_protocol_auth(
                http.post(&target_url)
                    .header("content-type", "application/json")
                    .header("accept", "audio/*, application/json"),
                auth_protocol,
                secret,
            )
            .json(payload)
        },
        client_identity,
    );

    let resp = tokio::select! {
        _ = cancel.changed() => {
            return Err(MediaAttemptFailure {
                http_status: None,
                category: ProbeErrorCategory::Cancelled,
                detail: "cancelled".into(),
                response_headers: BTreeMap::new(),
                request_url: sanitized_request_url,
                request_headers: sanitized_request_headers,
                request_body: sanitized_request_body,
                response_body: None,
            });
        }
        res = rb.send() => match res {
            Ok(r) => r,
            Err(err) => {
                return Err(MediaAttemptFailure {
                    http_status: None,
                    category: classify_reqwest_error(&err),
                    detail: format_reqwest_error(err, secret),
                    response_headers: BTreeMap::new(),
                    request_url: sanitized_request_url,
                    request_headers: sanitized_request_headers,
                    request_body: sanitized_request_body,
                    response_body: None,
                });
            }
        }
    };

    let status_code = resp.status().as_u16();
    let headers: HeaderMap = resp.headers().clone();
    let content_type = headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let sanitized_headers = collect_sanitized_headers(&headers, secret);

    if !(200..300).contains(&status_code) {
        let body_bytes = read_bounded_bytes(resp, MAX_ERROR_BODY_BYTES, false, Some(cancel))
            .await
            .unwrap_or_default();
        let body_text = String::from_utf8_lossy(&body_bytes);
        let category = classify_http_error(status_code, &headers, &body_text);
        let detail = scrub_secret(
            &extract_concise_error_detail(&body_text, Some(status_code)),
            secret,
        );
        let sanitized_response_body =
            (!body_text.trim().is_empty()).then(|| scrub_secret(&body_text, secret));
        return Err(MediaAttemptFailure {
            http_status: Some(status_code),
            category,
            detail,
            response_headers: sanitized_headers,
            request_url: sanitized_request_url,
            request_headers: sanitized_request_headers,
            request_body: sanitized_request_body,
            response_body: sanitized_response_body,
        });
    }

    // Stream response chunks to capture genuine time-to-first-audio-byte (`ttft_ms`)
    let mut raw_bytes = Vec::new();
    let mut ttft_ms: Option<u64> = None;
    let mut stream = resp.bytes_stream();
    loop {
        let next_chunk = tokio::select! {
            _ = cancel.changed() => {
                return Err(MediaAttemptFailure {
                    http_status: Some(status_code),
                    category: ProbeErrorCategory::Cancelled,
                    detail: "cancelled".into(),
                    response_headers: sanitized_headers,
                    request_url: sanitized_request_url,
                    request_headers: sanitized_request_headers,
                    request_body: sanitized_request_body,
                    response_body: None,
                });
            }
            chunk = stream.next() => chunk,
        };
        let Some(chunk_res) = next_chunk else { break };
        let chunk = match chunk_res {
            Ok(c) => c,
            Err(err) => {
                return Err(MediaAttemptFailure {
                    http_status: Some(status_code),
                    category: classify_reqwest_error(&err),
                    detail: format_reqwest_error(err, secret),
                    response_headers: sanitized_headers,
                    request_url: sanitized_request_url,
                    request_headers: sanitized_request_headers,
                    request_body: sanitized_request_body,
                    response_body: None,
                });
            }
        };
        if !chunk.is_empty() && ttft_ms.is_none() {
            ttft_ms = Some(started.elapsed().as_millis() as u64);
        }
        if raw_bytes.len().saturating_add(chunk.len()) > MAX_MEDIA_BYTES {
            return Err(MediaAttemptFailure {
                http_status: Some(status_code),
                category: ProbeErrorCategory::UpstreamError,
                detail: format!(
                    "audio response exceeded {} MiB limit",
                    MAX_MEDIA_BYTES >> 20
                ),
                response_headers: sanitized_headers,
                request_url: sanitized_request_url,
                request_headers: sanitized_request_headers,
                request_body: sanitized_request_body,
                response_body: None,
            });
        }
        raw_bytes.extend_from_slice(&chunk);
    }

    let total_ms = started.elapsed().as_millis() as u64;

    // 1. Direct binary audio stream (`audio/mpeg`, `audio/wav`, `audio/ogg`, etc.)
    if let Some(inspection) = inspect_audio_bytes(&raw_bytes, Some(&content_type)) {
        return Ok(RawSpeechOutcome {
            response_body: Some(format!(
                "[binary {} payload: {} bytes, format: {}]",
                inspection.mime_type,
                raw_bytes.len(),
                inspection.format
            )),
            bytes: raw_bytes,
            inspection,
            voice_used: voice_used.to_string(),
            ttft_ms: ttft_ms.or(Some(total_ms)),
            total_ms,
            http_status: status_code,
            endpoint_url: clean_endpoint_url,
            response_headers: sanitized_headers,
            request_url: sanitized_request_url,
            request_headers: sanitized_request_headers,
            request_body: sanitized_request_body,
        });
    }

    // 2. Direct raw PCM (`audio/L16` or `audio/pcm`) -> wrap as WAV
    let lower_ct = content_type.to_ascii_lowercase();
    if (lower_ct.contains("audio/l16") || lower_ct.contains("audio/pcm")) && raw_bytes.len() >= 32 {
        let rate = parse_pcm_sample_rate(&content_type);
        let wav_bytes = wrap_pcm16le_as_wav(&raw_bytes, rate, 1);
        return Ok(RawSpeechOutcome {
            response_body: Some(format!(
                "[raw PCM ({content_type}) wrapped as audio/wav: {} bytes]",
                wav_bytes.len()
            )),
            bytes: wav_bytes,
            inspection: AudioInspection {
                format: "WAV",
                mime_type: "audio/wav",
            },
            voice_used: voice_used.to_string(),
            ttft_ms: ttft_ms.or(Some(total_ms)),
            total_ms,
            http_status: status_code,
            endpoint_url: clean_endpoint_url,
            response_headers: sanitized_headers,
            request_url: sanitized_request_url,
            request_headers: sanitized_request_headers,
            request_body: sanitized_request_body,
        });
    }

    // 3. Check if upstream returned HTML or JSON (Gemini `inlineData` or proxy 200-error)
    let raw_text = String::from_utf8_lossy(&raw_bytes);
    if looks_like_html(Some(&content_type), &raw_text) {
        return Err(MediaAttemptFailure {
            http_status: Some(status_code),
            category: ProbeErrorCategory::NonJsonHtml,
            detail: "HTTP 200 returned HTML instead of audio stream".into(),
            response_headers: sanitized_headers,
            request_url: sanitized_request_url,
            request_headers: sanitized_request_headers,
            request_body: sanitized_request_body,
            response_body: Some(truncate_chars(&scrub_secret(&raw_text, secret), 4096)),
        });
    }

    if let Ok(val) = serde_json::from_str::<Value>(raw_text.trim()) {
        let summarized = serde_json::to_string_pretty(&summarize_media_json(&val, 0))
            .ok()
            .map(|s| scrub_secret(&s, secret));

        if let Some(err_obj) = val.get("error") {
            if !err_obj.is_null() {
                let detail = scrub_secret(
                    &extract_concise_error_detail(&raw_text, Some(status_code)),
                    secret,
                );
                let cat = classify_http_error(400, &headers, &raw_text);
                return Err(MediaAttemptFailure {
                    http_status: Some(status_code),
                    category: cat,
                    detail,
                    response_headers: sanitized_headers,
                    request_url: sanitized_request_url,
                    request_headers: sanitized_request_headers,
                    request_body: sanitized_request_body,
                    response_body: summarized,
                });
            }
        }

        if let Some((decoded_bytes, inline_mime)) = extract_audio_from_json(&val) {
            let inline_ct = inline_mime.as_deref().unwrap_or("");
            if let Some(inspection) = inspect_audio_bytes(&decoded_bytes, Some(inline_ct)) {
                return Ok(RawSpeechOutcome {
                    bytes: decoded_bytes,
                    inspection,
                    voice_used: voice_used.to_string(),
                    ttft_ms: ttft_ms.or(Some(total_ms)),
                    total_ms,
                    http_status: status_code,
                    endpoint_url: clean_endpoint_url,
                    response_headers: sanitized_headers,
                    request_url: sanitized_request_url,
                    request_headers: sanitized_request_headers,
                    request_body: sanitized_request_body,
                    response_body: summarized,
                });
            }
            let lower_inline = inline_ct.to_ascii_lowercase();
            if (lower_inline.contains("l16")
                || lower_inline.contains("pcm")
                || auth_protocol == ProtocolKind::GeminiNative)
                && decoded_bytes.len() >= 32
            {
                let rate = parse_pcm_sample_rate(inline_ct);
                let wav_bytes = wrap_pcm16le_as_wav(&decoded_bytes, rate, 1);
                return Ok(RawSpeechOutcome {
                    bytes: wav_bytes,
                    inspection: AudioInspection {
                        format: "WAV",
                        mime_type: "audio/wav",
                    },
                    voice_used: voice_used.to_string(),
                    ttft_ms: ttft_ms.or(Some(total_ms)),
                    total_ms,
                    http_status: status_code,
                    endpoint_url: clean_endpoint_url,
                    response_headers: sanitized_headers,
                    request_url: sanitized_request_url,
                    request_headers: sanitized_request_headers,
                    request_body: sanitized_request_body,
                    response_body: summarized,
                });
            }
        }

        return Err(MediaAttemptFailure {
            http_status: Some(status_code),
            category: ProbeErrorCategory::UpstreamError,
            detail: "HTTP 200 JSON did not contain valid audio data".into(),
            response_headers: sanitized_headers,
            request_url: sanitized_request_url,
            request_headers: sanitized_request_headers,
            request_body: sanitized_request_body,
            response_body: summarized,
        });
    }

    Err(MediaAttemptFailure {
        http_status: Some(status_code),
        category: ProbeErrorCategory::UpstreamError,
        detail: format!(
            "HTTP 200 payload ({} bytes, content-type: {}) is not a recognized audio format",
            raw_bytes.len(),
            if content_type.is_empty() {
                "none"
            } else {
                &content_type
            }
        ),
        response_headers: sanitized_headers,
        request_url: sanitized_request_url,
        request_headers: sanitized_request_headers,
        request_body: sanitized_request_body,
        response_body: Some(format!("[unrecognized payload: {} bytes]", raw_bytes.len())),
    })
}

#[allow(clippy::too_many_arguments, clippy::result_large_err)]
async fn execute_tts_flow(
    http: &reqwest::Client,
    base: &str,
    raw_url_mode: bool,
    secret: Option<&SecretString>,
    client_identity: Option<&str>,
    protocol: ProtocolKind,
    model_id: &str,
    input_text: &str,
    explicit_voice: Option<&str>,
    response_format: Option<TtsOutputFormat>,
    speed: Option<f64>,
    cancel: &mut watch::Receiver<bool>,
    started: Instant,
) -> std::result::Result<RawSpeechOutcome, MediaAttemptFailure> {
    let chosen_voice = explicit_voice
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| default_tts_voice(model_id, protocol));

    if protocol == ProtocolKind::GeminiNative {
        let url = build_gemini_model_action_url(base, raw_url_mode, model_id, "generateContent");
        let payload = json!({
            "contents": [{ "role": "user", "parts": [{ "text": input_text }] }],
            "generationConfig": {
                "responseModalities": ["AUDIO"],
                "speechConfig": {
                    "voiceConfig": {
                        "prebuiltVoiceConfig": {
                            "voiceName": chosen_voice
                        }
                    }
                }
            }
        });
        let mut res = send_single_tts_attempt(
            http,
            &url,
            ProtocolKind::GeminiNative,
            secret,
            client_identity,
            &payload,
            &chosen_voice,
            false,
            cancel,
            started,
        )
        .await;
        if let Err(ref fail) = res {
            if matches!(fail.http_status, Some(401 | 403))
                && secret.is_some_and(|s| !s.is_empty())
                && !*cancel.borrow()
            {
                res = send_single_tts_attempt(
                    http,
                    &url,
                    ProtocolKind::GeminiNative,
                    secret,
                    client_identity,
                    &payload,
                    &chosen_voice,
                    true,
                    cancel,
                    started,
                )
                .await;
            }
        }
        return res;
    }

    // OpenAI-compatible `POST /v1/audio/speech`
    let url = build_audio_speech_url(base, raw_url_mode);
    let fmt = response_format.unwrap_or(TtsOutputFormat::Mp3);
    let mut payload = json!({
        "model": model_id,
        "input": input_text,
        "voice": chosen_voice,
        "response_format": fmt.as_wire_str(),
    });
    if let Some(spd) = speed.filter(|s| s.is_finite() && *s >= 0.25 && *s <= 4.0) {
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("speed".into(), json!(spd));
        }
    }

    let first = send_single_tts_attempt(
        http,
        &url,
        ProtocolKind::OpenAiChat,
        secret,
        client_identity,
        &payload,
        &chosen_voice,
        false,
        cancel,
        started,
    )
    .await;

    let Err(first_fail) = first else {
        return first;
    };

    if *cancel.borrow() || !matches!(first_fail.http_status, Some(400 | 422)) {
        return Err(first_fail);
    }

    let err_lower = first_fail.detail.to_ascii_lowercase();

    // Retry without optional `response_format` / `speed` if a strict relay rejected them
    if err_lower.contains("response_format") || err_lower.contains("speed") {
        let minimal = json!({
            "model": model_id,
            "input": input_text,
            "voice": chosen_voice,
        });
        if let Ok(ok) = send_single_tts_attempt(
            http,
            &url,
            ProtocolKind::OpenAiChat,
            secret,
            client_identity,
            &minimal,
            &chosen_voice,
            false,
            cancel,
            started,
        )
        .await
        {
            return Ok(ok);
        }
    }

    // If user didn't force an explicit voice and upstream rejected our heuristic voice,
    // try alternative common default voices (`Cherry` / `alloy`).
    if explicit_voice
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .is_none()
        && err_lower.contains("voice")
    {
        let fallback_voice = if chosen_voice == "alloy" {
            "Cherry"
        } else {
            "alloy"
        };
        let retry_payload = json!({
            "model": model_id,
            "input": input_text,
            "voice": fallback_voice,
        });
        if let Ok(ok) = send_single_tts_attempt(
            http,
            &url,
            ProtocolKind::OpenAiChat,
            secret,
            client_identity,
            &retry_payload,
            fallback_voice,
            false,
            cancel,
            started,
        )
        .await
        {
            return Ok(ok);
        }
    }

    Err(first_fail)
}

/// Probe a Text-to-Speech (TTS) model, returning a standard [`ProbeModelResult`].
pub(crate) async fn probe_tts_model(
    http: &reqwest::Client,
    base: &str,
    req: &ProbeModelRequest,
    cancel: &mut watch::Receiver<bool>,
    started: Instant,
) -> ProbeModelResult {
    let default_text = if req.language.eq_ignore_ascii_case("zh-CN")
        || req.language.to_ascii_lowercase().starts_with("zh")
    {
        "你好。"
    } else {
        "Hi."
    };
    let input_text = match req.profile {
        ProbeProfile::Custom => req
            .custom_prompt
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(default_text),
        _ => default_text,
    };

    match execute_tts_flow(
        http,
        base,
        req.raw_url_mode,
        req.secret.as_ref(),
        req.client_identity.as_deref(),
        req.protocol,
        &req.model_id,
        input_text,
        None,
        Some(TtsOutputFormat::Mp3),
        None,
        cancel,
        started,
    )
    .await
    {
        Ok(ok) => {
            let size_str = format_byte_size(ok.bytes.len());
            let preview = format!(
                "🔊 {} · {size_str} (voice: {})",
                ok.inspection.format, ok.voice_used
            );
            let full = format!(
                "Audio synthesis verified: format={} ({}), size={} bytes, voice={}",
                ok.inspection.format,
                ok.inspection.mime_type,
                ok.bytes.len(),
                ok.voice_used
            );

            ProbeModelResult {
                model_id: req.model_id.clone(),
                protocol: req.protocol,
                status: ProbeModelStatus::Passed,
                ttft_ms: ok.ttft_ms,
                total_ms: ok.total_ms,
                output_tokens: None,
                input_tokens: None,
                cache_read_tokens: None,
                cache_creation_tokens: None,
                tokens_per_sec: None,
                reply_preview: Some(preview),
                full_reply: Some(full),
                returned_model: None,
                model_mismatch: false,
                repetition_warning: false,
                http_status: Some(ok.http_status),
                error_category: None,
                error_detail: None,
                suggested_protocol: None,
                retry_usage: None,
                active_probes: Vec::new(),
                response_headers: ok.response_headers,
                request_url: Some(ok.request_url),
                request_headers: ok.request_headers,
                request_body: ok.request_body,
                response_body: ok.response_body,
            }
        }
        Err(fail) => attach_exchange(
            failed_probe_result(
                &req.model_id,
                req.protocol,
                started,
                fail.http_status,
                fail.category,
                fail.detail,
                None,
                fail.response_headers,
            ),
            fail.request_url,
            fail.request_headers,
            fail.request_body,
            fail.response_body,
        ),
    }
}

/// Interactive Text-to-Speech synthesis for the right-hand Playground drawer.
pub async fn generate_speech(
    http: &reqwest::Client,
    req: GenerateSpeechRequest,
    mut cancel: watch::Receiver<bool>,
) -> Result<GenerateSpeechResult> {
    validate_http_url(&req.base_url)?;
    let input_text = req.input.trim();
    if input_text.is_empty() {
        return Err(Error::Config("speech input text cannot be empty".into()));
    }
    let base = normalize_base_url(&req.base_url, req.raw_url_mode);
    let started = Instant::now();

    let fut = execute_tts_flow(
        http,
        &base,
        req.raw_url_mode,
        req.secret.as_ref(),
        req.client_identity.as_deref(),
        req.protocol,
        &req.model_id,
        input_text,
        req.voice.as_deref(),
        req.response_format,
        req.speed,
        &mut cancel,
        started,
    );

    let ok = match tokio::time::timeout(TTS_PROBE_TOTAL_TIMEOUT, fut).await {
        Ok(Ok(res)) => res,
        Ok(Err(fail)) => {
            let prefix = fail
                .http_status
                .map(|c| format!("HTTP {c}: "))
                .unwrap_or_default();
            return Err(Error::Other(anyhow::anyhow!("{prefix}{}", fail.detail)));
        }
        Err(_) => {
            return Err(Error::Other(anyhow::anyhow!(
                "speech synthesis timed out after {}s",
                TTS_PROBE_TOTAL_TIMEOUT.as_secs()
            )));
        }
    };

    let b64 = base64::engine::general_purpose::STANDARD.encode(&ok.bytes);
    let data_uri = format!("data:{};base64,{b64}", ok.inspection.mime_type);
    Ok(GenerateSpeechResult {
        data_uri,
        mime_type: ok.inspection.mime_type.to_string(),
        format: ok.inspection.format.to_string(),
        byte_length: ok.bytes.len(),
        voice_used: ok.voice_used,
        ttft_ms: ok.ttft_ms,
        total_ms: ok.total_ms,
        http_status: ok.http_status,
        endpoint_url: ok.endpoint_url,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tester::active_probes::RED_16X16_PNG_BASE64;

    #[test]
    fn inspects_png_dimensions_and_signature() {
        let bytes = decode_base64_flexible(RED_16X16_PNG_BASE64).unwrap();
        let info = inspect_image_bytes(&bytes).expect("valid 16x16 PNG");
        assert_eq!(info.format, "PNG");
        assert_eq!(info.mime_type, "image/png");
        assert_eq!(info.width, Some(16));
        assert_eq!(info.height, Some(16));
    }

    #[test]
    fn wraps_raw_pcm_into_valid_wav_container() {
        let pcm = vec![0u8; 480];
        let wav = wrap_pcm16le_as_wav(&pcm, 24_000, 1);
        assert_eq!(wav.len(), 44 + 480);
        let info = inspect_audio_bytes(&wav, Some("audio/wav")).expect("valid WAV");
        assert_eq!(info.format, "WAV");
        assert_eq!(info.mime_type, "audio/wav");
    }

    #[test]
    fn distinguishes_mp3_and_adts_aac_and_rejects_html() {
        let mp3_id3 = [b"ID3\x04\x00\x00\x00\x00\x00\x00".as_slice(), &[0u8; 32]].concat();
        assert_eq!(inspect_audio_bytes(&mp3_id3, None).unwrap().format, "MP3");

        let mp3_sync = [&[0xFF, 0xFB, 0x90, 0x64], &[0u8; 32][..]].concat();
        assert_eq!(inspect_audio_bytes(&mp3_sync, None).unwrap().format, "MP3");

        let aac_adts = [&[0xFF, 0xF1, 0x50, 0x80], &[0u8; 32][..]].concat();
        assert_eq!(inspect_audio_bytes(&aac_adts, None).unwrap().format, "AAC");

        let html = b"<!DOCTYPE html><html><body>Error</body></html>";
        assert!(inspect_audio_bytes(html, Some("audio/mpeg")).is_none());
    }

    #[test]
    fn blocks_ssrf_to_private_hosts_from_public_endpoints() {
        assert!(is_disallowed_ssrf_image_target(
            "http://127.0.0.1:8080/secret.png",
            "https://api.example.com/v1"
        ));
        assert!(is_disallowed_ssrf_image_target(
            "http://169.254.169.254/latest/meta-data",
            "http://127.0.0.1:11434/v1"
        ));
        assert!(!is_disallowed_ssrf_image_target(
            "https://cdn.openai.com/img/123.png",
            "https://api.openai.com/v1"
        ));
        // Local SD / ComfyUI server referencing its own loopback output URL is allowed
        assert!(!is_disallowed_ssrf_image_target(
            "http://127.0.0.1:7860/outputs/img.png",
            "http://127.0.0.1:7860/v1"
        ));
    }
}
