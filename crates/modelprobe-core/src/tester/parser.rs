//! Smart Input Parser (`CONTRACT.md` §3.4.4).
//!
//! Zero-dependency parser kept in lockstep with `src/lib/tester/parser.ts` and
//! verified against all 14 golden cases in `fixtures/tester_parser_fixtures.json`.

use std::collections::HashSet;
use std::net::IpAddr;

use super::{ParsedEndpointInput, ProtocolKind, TesterClipboardPeek};

/// Parse arbitrary pasted text (chat snippets, cURL, `.env`, Telegram reports,
/// URL + Key pairs, etc.) into a structured [`ParsedEndpointInput`].
pub fn parse_endpoint_input(raw: &str) -> ParsedEndpointInput {
    let preprocessed = preprocess(raw);
    let stitched = stitch_wrapped_keys(&preprocessed);
    let joined = stitched.join("\n");

    let (mut base_url, raw_url_mode, url_protocol_hint, url_candidate_model) =
        extract_and_normalize_url(&joined);
    let api_keys = extract_api_keys(&stitched, base_url.is_some());

    // Step 4b: When no URL was provided, infer official endpoint ONLY for exclusive
    // high-confidence key prefixes (never guess for ambiguous generic `sk-` keys).
    let (key_vendor_hint, key_protocol_hint) = if base_url.is_none() {
        if let Some((inferred_url, inferred_vendor, inferred_proto)) = api_keys
            .first()
            .and_then(|k| infer_provider_from_exclusive_key(k))
        {
            base_url = Some(inferred_url.to_string());
            (Some(inferred_vendor.to_string()), Some(inferred_proto))
        } else {
            (None, None)
        }
    } else {
        (None, None)
    };

    let protocol_hint = url_protocol_hint
        .or(key_protocol_hint)
        .or_else(|| infer_protocol_fallback(&joined, base_url.as_deref(), &api_keys));
    let vendor_hint = extract_vendor_hint(&stitched, base_url.as_deref()).or(key_vendor_hint);
    let candidate_models =
        extract_candidate_models(&stitched, &joined, url_candidate_model, &api_keys);

    ParsedEndpointInput {
        base_url,
        raw_url_mode,
        api_keys,
        vendor_hint,
        protocol_hint,
        candidate_models,
    }
}

/// Produce a privacy-safe clipboard peek summary without returning raw text or
/// any key characters (`CONTRACT.md` §3.4.2).
pub fn peek_clipboard_text(raw: &str) -> TesterClipboardPeek {
    let parsed = parse_endpoint_input(raw);
    let host = parsed.base_url.as_deref().and_then(extract_host);
    let is_local = host
        .as_deref()
        .map(is_loopback_or_lan_host)
        .unwrap_or(false);
    let detected = parsed.base_url.is_some() && (!parsed.api_keys.is_empty() || is_local);

    if detected {
        TesterClipboardPeek {
            detected: true,
            host,
            key_count: parsed.api_keys.len(),
            vendor_hint: parsed.vendor_hint,
            protocol_hint: parsed.protocol_hint,
        }
    } else {
        TesterClipboardPeek {
            detected: false,
            host: None,
            key_count: 0,
            vendor_hint: None,
            protocol_hint: None,
        }
    }
}

/// Extract `host` or `host:port` from an `http(s)://` URL.
pub fn extract_host(url: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(url).ok()?;
    let host = parsed.host_str()?;
    Some(match parsed.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    })
}

/// Returns `true` for loopback (`localhost`, `127.0.0.1`, `[::1]`) or RFC1918 /
/// link-local LAN addresses (`CONTRACT.md` §3.4.4).
pub fn is_loopback_or_lan_host(host_or_authority: &str) -> bool {
    let host_only = strip_port_from_authority(host_or_authority);
    let lower = host_only.to_ascii_lowercase();
    if lower == "localhost" || lower.ends_with(".local") {
        return true;
    }
    let ip_str = lower
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(&lower);
    if let Ok(ip) = ip_str.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => {
                v4.is_loopback()
                    || v4.is_private()
                    || v4.is_link_local()
                    || v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 64
            }
            IpAddr::V6(v6) => {
                v6.is_loopback()
                    || (v6.segments()[0] & 0xfe00) == 0xfc00 // fc00::/7 ULA
                    || (v6.segments()[0] & 0xffc0) == 0xfe80 // fe80::/10 link-local
            }
        };
    }
    false
}

fn strip_port_from_authority(authority: &str) -> &str {
    if let Some(rest) = authority.strip_prefix('[') {
        if let Some(end) = rest.find(']') {
            return &authority[..=end + 1];
        }
        return authority;
    }
    authority.split(':').next().unwrap_or(authority)
}

/// Step 1: strip invisible zero-width characters, normalize line endings, drop
/// Markdown code fences, and convert full-width colons to ASCII `:`.
fn preprocess(raw: &str) -> Vec<String> {
    let mut cleaned = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\u{200B}' | '\u{200C}' | '\u{200D}' | '\u{FEFF}' | '\u{2060}' => {}
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                cleaned.push('\n');
            }
            '\u{FF1A}' => cleaned.push(':'),
            other => cleaned.push(other),
        }
    }

    cleaned
        .split('\n')
        .filter(|line| !line.trim_start().starts_with("```"))
        .map(ToString::to_string)
        .collect()
}

fn is_key_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')
}

fn is_aiza_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '_' | '-')
}

/// Extract trailing key prefix/fragment at the end of a line, if present.
fn trailing_key_fragment(line: &str) -> Option<&str> {
    let trimmed = line.trim_end();
    if trimmed.is_empty() {
        return None;
    }
    // Find the start of the last token separated by whitespace or key-value punctuation.
    let start = trimmed
        .rfind(|c: char| c.is_whitespace() || matches!(c, ':' | '=' | '"' | '\'' | '`' | ',' | ';'))
        .map(|idx| idx + 1)
        .unwrap_or(0);
    let token = &trimmed[start..];
    if (token.starts_with("sk-") && token.chars().all(is_key_char))
        || (token.starts_with("AIza") && token.chars().all(is_aiza_char))
        || (token.starts_with("AQ.") && token[3..].chars().all(is_aiza_char))
        || (token.starts_with("gsk_") && token.chars().all(is_aiza_char))
        || (token.starts_with("xai-") && token.chars().all(is_aiza_char))
        || (token.starts_with("nvapi-") && token.chars().all(is_aiza_char))
        || (token.starts_with("hf_") && token.chars().all(is_aiza_char))
    {
        Some(token)
    } else {
        None
    }
}

const MODEL_ID_PREFIXES: &[&str] = &[
    "gpt-",
    "gpt_",
    "claude-",
    "claude_",
    "gemini-",
    "gemini_",
    "deepseek-",
    "deepseek_",
    "qwen",
    "llama",
    "mistral",
    "codex-",
    "o1-",
    "o3-",
    "o4-",
    "glm-",
    "kimi-",
    "text-embedding",
    "whisper",
    "dall-e",
    "tts-",
    "bge-",
    "jina-",
    "rerank",
    "embed-",
    "embedding-",
    "meta-",
    "google-",
    "openai-",
    "anthropic-",
    "cohere-",
    "moonshot-",
    "yi-",
    "baichuan",
    "internlm",
    "minimax",
    "doubao",
    "ernie",
    "spark-",
    "hunyuan",
    "step-",
    "sonar-",
    "command-",
    "gemma-",
    "phi-",
    "mixtral",
    "pixtral",
    "devstral",
    "magistral",
    "granite",
    "nova-",
    "titan-",
    "jamba-",
    "grok-",
    "flux-",
    "sdxl",
    "midjourney",
    "sora-",
];

const NON_KEY_PREFIX_SEGMENTS: &[&str] = &[
    "http",
    "https",
    "www",
    "utf",
    "iso",
    "sha",
    "md5",
    "base64",
    "uuid",
    "null",
    "true",
    "false",
    "model",
    "models",
    "chat",
    "completions",
    "messages",
    "responses",
    "bearer",
    "content",
    "application",
    "text",
    "image",
    "audio",
    "video",
    "file",
    "data",
    "error",
    "status",
    "version",
    "release",
    "build",
    "commit",
    "branch",
    "feature",
    "fix",
    "chore",
    "docs",
    "test",
    "tests",
    "spec",
    "config",
    "setting",
    "settings",
    "option",
    "options",
    "param",
    "params",
    "header",
    "headers",
    "request",
    "response",
    "client",
    "server",
    "endpoint",
    "anthropic",
    "openai",
    "google",
    "gemini",
    "claude",
    "deepseek",
    "qwen",
    "llama",
    "mistral",
    "codex",
    "gpt",
];

const KEY_LINE_LABELS: &[&str] = &[
    "key",
    "api key",
    "api_key",
    "api-key",
    "apikey",
    "token",
    "api token",
    "api_token",
    "api-token",
    "auth token",
    "auth_token",
    "auth-token",
    "access token",
    "access_token",
    "access-token",
    "bearer token",
    "bearer_token",
    "bearer-token",
    "secret",
    "secret key",
    "secret_key",
    "secret-key",
    "api secret",
    "api_secret",
    "api-secret",
    "密钥",
    "接口密钥",
    "api密钥",
    "api 密钥",
    "令牌",
];

fn looks_like_model_id_continuation(token: &str) -> bool {
    let lower = token.to_ascii_lowercase();
    MODEL_ID_PREFIXES.iter().any(|p| lower.starts_with(p))
}

fn trailing_labeled_custom_key_fragment(line: &str) -> Option<&str> {
    let trimmed = line.trim_end();
    let sep_idx = trimmed.find(':')?;
    let lhs = trimmed[..sep_idx]
        .trim()
        .trim_start_matches(['-', '*', '•'])
        .trim()
        .trim_matches(|c: char| matches!(c, '"' | '\'' | '`' | '*'))
        .trim()
        .to_ascii_lowercase();
    let normalized_lhs = lhs.split_whitespace().collect::<Vec<_>>().join(" ");
    if !KEY_LINE_LABELS.contains(&normalized_lhs.as_str()) {
        return None;
    }
    let frag = trimmed[sep_idx + 1..].trim();
    if frag.len() < 3 || frag.len() >= 16 || !frag.chars().all(is_key_char) {
        return None;
    }
    let first = frag.as_bytes()[0];
    if !first.is_ascii_lowercase() {
        return None;
    }
    let sep_pos = frag.find(['_', '-'])?;
    if !(2..=12).contains(&sep_pos) {
        return None;
    }
    if frag[..sep_pos]
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
    {
        Some(frag)
    } else {
        None
    }
}

/// Step 2: stitch API keys broken across a newline.
fn stitch_wrapped_keys(lines: &[String]) -> Vec<String> {
    let mut out = Vec::with_capacity(lines.len());
    let mut i = 0;
    while i < lines.len() {
        let mut current = lines[i].clone();
        let known_frag = trailing_key_fragment(&current);
        let custom_frag = if known_frag.is_none() {
            trailing_labeled_custom_key_fragment(&current)
        } else {
            None
        };
        if let Some(frag) = known_frag.or(custom_frag) {
            let is_custom = known_frag.is_none();
            let frag_is_clearly_incomplete = is_custom
                || (frag.starts_with("sk-") && frag.len() < 15)
                || (frag.starts_with("AIza") && frag.len() < 24)
                || (frag.starts_with("AQ.") && frag.len() < 23)
                || (frag.starts_with("gsk_") && frag.len() < 20)
                || (frag.starts_with("xai-") && frag.len() < 20)
                || (frag.starts_with("nvapi-") && frag.len() < 22)
                || (frag.starts_with("hf_") && frag.len() < 19);
            // Look ahead to the next non-empty line.
            let mut j = i + 1;
            while j < lines.len() && lines[j].trim().is_empty() {
                j += 1;
            }
            if j < lines.len() {
                let next = lines[j].trim();
                let is_single_token = next.len() >= 8
                    && !next.contains(':')
                    && !next.starts_with("http://")
                    && !next.starts_with("https://")
                    && !next.starts_with("sk-")
                    && !next.starts_with("AIza")
                    && !next.starts_with("AQ.")
                    && !next.starts_with("gsk_")
                    && !next.starts_with("xai-")
                    && !next.starts_with("nvapi-")
                    && !next.starts_with("hf_")
                    && !looks_like_prefixed_high_entropy_key(next)
                    && next.chars().all(is_key_char);
                let avoid_model_stitch = (is_custom || !frag_is_clearly_incomplete)
                    && looks_like_model_id_continuation(next);
                if is_single_token && !avoid_model_stitch {
                    current = format!("{}{}", current.trim_end(), next);
                    out.push(current);
                    i = j + 1;
                    continue;
                }
            }
        }
        out.push(current);
        i += 1;
    }
    out
}

fn clean_key_candidate(raw: &str) -> String {
    let trimmed = raw
        .trim()
        .trim_matches(|c: char| matches!(c, '"' | '\'' | '`' | '(' | ')' | '[' | ']' | '<' | '>'));
    let trimmed = trimmed.trim_end_matches(|c: char| {
        matches!(
            c,
            ',' | ';' | '.' | ')' | ']' | '}' | '"' | '\'' | '`' | '，' | '。' | '；' | '！' | '？'
        )
    });
    trimmed.to_string()
}

fn is_valid_key_candidate(candidate: &str) -> bool {
    if candidate.len() < 12 || candidate.len() > 512 {
        return false;
    }
    if candidate.contains(char::is_whitespace)
        || candidate.contains("...")
        || candidate.contains('…')
        || candidate.contains('*')
        || candidate.contains('•')
        || candidate.starts_with('$')
        || candidate.starts_with('<')
        || candidate.starts_with("http://")
        || candidate.starts_with("https://")
    {
        return false;
    }
    let lower = candidate.to_ascii_lowercase();
    const PLACEHOLDERS: &[&str] = &[
        "your-api-key",
        "your_api_key",
        "your-openai-api-key",
        "your_openai_api_key",
        "your-key",
        "your_key",
        "api-key",
        "api_key",
        "sk-your-key",
        "sk-your-api-key",
        "sk-xxx",
        "sk-xxxx",
        "sk-xxxxx",
        "sk-xxxxxxxx",
        "sk-xxxxxxxxxxxx",
        "sk-...",
        "replace-me",
        "replace_me",
        "changeme",
        "placeholder",
        "api_key_here",
        "dummy",
    ];
    if PLACEHOLDERS.iter().any(|p| lower == *p) {
        return false;
    }
    if candidate.contains('_')
        && candidate
            .strip_prefix('$')
            .unwrap_or(candidate)
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
    {
        return false;
    }
    if lower.starts_with("sk-")
        && (lower[3..].chars().all(|c| c == 'x' || c == '-')
            || lower[3..].chars().all(|c| c == '*'))
    {
        return false;
    }
    let distinct: HashSet<char> = candidate.chars().collect();
    distinct.len() > 2
}

struct EntropyStats {
    len: usize,
    upper: usize,
    lower: usize,
    digit: usize,
    hex: usize,
    sep: usize,
    max_alnum_run: usize,
    transitions: usize,
    distinct: usize,
}

fn measure_entropy_stats(s: &str) -> EntropyStats {
    let mut upper = 0usize;
    let mut lower = 0usize;
    let mut digit = 0usize;
    let mut hex = 0usize;
    let mut sep = 0usize;
    let mut max_alnum_run = 0usize;
    let mut cur_alnum_run = 0usize;
    let mut transitions = 0usize;
    let mut prev_class: i8 = -1;
    let mut distinct = HashSet::new();

    for ch in s.chars() {
        distinct.insert(ch);
        let cls: i8 = if ch.is_ascii_uppercase() {
            upper += 1;
            if ('A'..='F').contains(&ch) {
                hex += 1;
            }
            0
        } else if ch.is_ascii_lowercase() {
            lower += 1;
            if ('a'..='f').contains(&ch) {
                hex += 1;
            }
            1
        } else if ch.is_ascii_digit() {
            digit += 1;
            hex += 1;
            2
        } else {
            if matches!(ch, '-' | '_' | '.') {
                sep += 1;
            }
            -1
        };

        if cls != -1 {
            cur_alnum_run += 1;
            if cur_alnum_run > max_alnum_run {
                max_alnum_run = cur_alnum_run;
            }
            if prev_class != -1 && cls != prev_class {
                transitions += 1;
            }
            prev_class = cls;
        } else {
            cur_alnum_run = 0;
            prev_class = -1;
        }
    }

    EntropyStats {
        len: s.len(),
        upper,
        lower,
        digit,
        hex,
        sep,
        max_alnum_run,
        transitions,
        distinct: distinct.len(),
    }
}

fn is_known_sub_prefix(seg: &str) -> bool {
    if matches!(
        seg,
        "live" | "test" | "prod" | "dev" | "api" | "key" | "proj" | "org" | "svc" | "pub" | "sec"
    ) {
        return true;
    }
    if let Some(rest) = seg.strip_prefix('v') {
        return !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit());
    }
    false
}

/// Split `<first_seg>([_-]<sub_prefix>)?[_-]<tail>` matching TS `PREFIXED_CUSTOM_KEY_RE`.
fn split_custom_prefixed_key(token: &str) -> Option<(String, &str)> {
    if !token
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return None;
    }
    let first_byte = *token.as_bytes().first()?;
    if !first_byte.is_ascii_alphabetic() {
        return None;
    }
    let sep1 = token.find(['_', '-'])?;
    if !(2..=12).contains(&sep1) {
        return None;
    }
    let first_seg = &token[..sep1];
    if !first_seg.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return None;
    }
    let first_seg_lower = first_seg.to_ascii_lowercase();
    let after1 = &token[sep1 + 1..];
    // Prefer two-part prefix if second segment is a known sub-prefix and remaining tail >= 16 chars
    if let Some(sep2) = after1.find(['_', '-']) {
        let seg2 = &after1[..sep2];
        let tail2 = &after1[sep2 + 1..];
        if is_known_sub_prefix(seg2) && tail2.len() >= 16 {
            return Some((first_seg_lower, tail2));
        }
    }
    if after1.len() >= 16 {
        Some((first_seg_lower, after1))
    } else {
        None
    }
}

/// Matches non-`sk-` custom-prefixed high-entropy API keys such as
/// `dahl_...`, `fw_...`, `pplx-...`, `tgp_v1_...`, `csk-...`, `r8_...`, `ms-...`.
fn looks_like_prefixed_high_entropy_key(token: &str) -> bool {
    if token.len() < 20 || token.len() > 256 || token.contains("..") {
        return false;
    }
    if !is_valid_key_candidate(token) || looks_like_model_id_continuation(token) {
        return false;
    }
    let Some((first_seg, tail)) = split_custom_prefixed_key(token) else {
        return false;
    };
    if NON_KEY_PREFIX_SEGMENTS.contains(&first_seg.as_str()) {
        return false;
    }

    let stats = measure_entropy_stats(tail);
    if stats.distinct < 8 {
        return false;
    }

    // Branch A: Mixed-case + digits (base62 / base64url)
    if stats.len >= 16
        && (stats.upper >= 3 || (stats.upper >= 2 && stats.digit >= 2))
        && stats.lower >= 2
        && stats.digit >= 1
        && stats.max_alnum_run >= 12
        && stats.sep <= 4
        && stats.transitions * 4 >= stats.len
    {
        return true;
    }

    // Branch B: Pure hex or UUID-like hex tail (e.g. pplx-<hex>, ms-<uuid>)
    if stats.hex >= 32
        && tail.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
        && stats.digit >= 4
        && stats.hex.saturating_sub(stats.digit) >= 4
    {
        return true;
    }

    // Branch C: Interleaved lowercase + digits (base36 / base32, e.g. csk-...)
    if stats.len >= 24
        && stats.upper == 0
        && stats.lower >= 4
        && stats.digit >= 4
        && stats.sep <= 1
        && stats.max_alnum_run >= 20
        && stats.transitions >= 6
    {
        return true;
    }

    // Branch D: Mixed-case letters-only high-entropy tail (base52/base64 with 0 digits by chance)
    if stats.len >= 20
        && stats.sep == 0
        && stats.upper >= 4
        && stats.lower >= 4
        && stats.max_alnum_run >= 20
        && stats.transitions * 4 >= stats.len
    {
        return true;
    }

    false
}

fn is_uuid_token(token: &str) -> bool {
    let bytes = token.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    for (i, &b) in bytes.iter().enumerate() {
        if matches!(i, 8 | 13 | 18 | 23) {
            if b != b'-' {
                return false;
            }
        } else if !b.is_ascii_hexdigit() {
            return false;
        }
    }
    let distinct: HashSet<u8> = bytes
        .iter()
        .copied()
        .filter(|&b| b != b'-')
        .map(|b| b.to_ascii_lowercase())
        .collect();
    distinct.len() >= 6
}

fn looks_like_zhipu_dotted_key(token: &str) -> bool {
    let Some((head, tail)) = token.split_once('.') else {
        return false;
    };
    if tail.contains('.') {
        return false;
    }
    if !(16..=64).contains(&head.len()) || !(12..=64).contains(&tail.len()) {
        return false;
    }
    if !head.bytes().all(|b| b.is_ascii_hexdigit())
        || !tail
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return false;
    }
    let hs = measure_entropy_stats(head);
    let ts = measure_entropy_stats(tail);
    hs.digit >= 4 && hs.hex.saturating_sub(hs.digit) >= 4 && ts.distinct >= 8
}

fn looks_like_jwt_key(token: &str) -> bool {
    if !token.starts_with("eyJ") {
        return false;
    }
    let mut parts = token.split('.');
    let (Some(p1), Some(p2), Some(p3), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    let ok = |p: &str| {
        p.len() >= 10
            && p.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    };
    ok(p1) && ok(p2) && ok(p3)
}

/// Matches bare (unprefixed) high-entropy secrets such as UUIDs, 32+ char hex,
/// Zhipu `<hex>.<secret>`, JWTs, or random base62/base64 tokens.
/// Only used when paired with an endpoint URL.
fn looks_like_bare_high_entropy_key(token: &str) -> bool {
    if token.len() < 24
        || token.len() > 512
        || token.contains("..")
        || token.contains('/')
        || token.contains(':')
    {
        return false;
    }
    if !is_valid_key_candidate(token) || looks_like_model_id_continuation(token) {
        return false;
    }

    if is_uuid_token(token) || looks_like_zhipu_dotted_key(token) || looks_like_jwt_key(token) {
        return true;
    }

    if (32..=128).contains(&token.len()) && token.bytes().all(|b| b.is_ascii_hexdigit()) {
        let stats = measure_entropy_stats(token);
        if stats.digit >= 4 && stats.hex.saturating_sub(stats.digit) >= 4 && stats.distinct >= 8 {
            return true;
        }
    }

    if !token
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'+' | b'=' | b'-'))
    {
        return false;
    }

    let stats = measure_entropy_stats(token);
    if stats.distinct < 8 || stats.sep > 2 {
        return false;
    }

    if stats.upper >= 3
        && stats.lower >= 3
        && stats.digit >= 2
        && stats.transitions * 4 >= stats.len
    {
        return true;
    }

    if stats.upper == 0
        && stats.lower >= 4
        && stats.digit >= 4
        && stats.sep == 0
        && stats.transitions * 4 >= stats.len
    {
        return true;
    }

    if stats.len >= 28
        && stats.upper >= 5
        && stats.lower >= 5
        && stats.sep == 0
        && stats.transitions * 4 >= stats.len
    {
        return true;
    }

    false
}

fn extract_labeled_key_from_line(line: &str) -> Option<String> {
    let mut trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    for prefix in ["✅", "❌", "🔑", "•", "-", "*"] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            if rest.starts_with(char::is_whitespace) {
                trimmed = rest.trim_start();
                break;
            }
        }
    }
    if let Some(rest) = trimmed.strip_prefix("export ") {
        trimmed = rest.trim_start();
    } else if let Some(rest) = trimmed.strip_prefix("EXPORT ") {
        trimmed = rest.trim_start();
    }

    let sep_idx = trimmed.find([':', '='])?;
    if sep_idx == 0 {
        return None;
    }

    let raw_label = trimmed[..sep_idx]
        .trim()
        .trim_matches(|c: char| matches!(c, '"' | '\'' | '`' | '*'))
        .trim()
        .to_ascii_lowercase();
    let normalized_label = raw_label.split_whitespace().collect::<Vec<_>>().join(" ");
    if !KEY_LINE_LABELS.contains(&normalized_label.as_str()) {
        return None;
    }

    let mut rhs = trimmed[sep_idx + 1..].trim();
    if rhs.is_empty() {
        return None;
    }
    if rhs.len() >= 7 && rhs[..7].eq_ignore_ascii_case("bearer ") {
        rhs = rhs[7..].trim();
    }

    let token = if let Some(first) = rhs
        .chars()
        .next()
        .filter(|&c| matches!(c, '"' | '\'' | '`'))
    {
        let rest = &rhs[first.len_utf8()..];
        rest.find(first).map(|end| &rest[..end]).unwrap_or(rest)
    } else {
        let no_comment = rhs.split('#').next().unwrap_or(rhs).trim();
        no_comment
            .split(|c: char| c.is_whitespace() || matches!(c, ',' | ';'))
            .next()
            .unwrap_or("")
    };

    let cleaned = clean_key_candidate(token);
    if is_valid_key_candidate(&cleaned) {
        Some(cleaned)
    } else {
        None
    }
}

fn push_unique_key(keys: &mut Vec<String>, seen: &mut HashSet<String>, raw: &str) {
    let cleaned = clean_key_candidate(raw);
    if is_valid_key_candidate(&cleaned) && seen.insert(cleaned.clone()) {
        keys.push(cleaned);
    }
}

fn is_word_boundary_before(s: &str, byte_idx: usize) -> bool {
    if byte_idx == 0 {
        return true;
    }
    let Some(prev) = s[..byte_idx].chars().next_back() else {
        return true;
    };
    !(prev.is_ascii_alphanumeric() || prev == '_' || prev == '-')
}

/// Step 3: extract API keys from auth headers, `.env` vars, labeled key lines,
/// standalone known/custom-prefixed keys, and contextual bare secrets, preserving
/// first-seen order without duplicates.
fn extract_api_keys(lines: &[String], has_url: bool) -> Vec<String> {
    let mut keys = Vec::new();
    let mut seen = HashSet::new();

    for line in lines {
        let lower = line.to_ascii_lowercase();

        // a) Authorization: Bearer <token>
        if let Some(pos) = lower.find("bearer ") {
            let after = line[pos + "bearer ".len()..].trim_start();
            let token = after
                .split(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '`' | ',' | ';'))
                .next()
                .unwrap_or("");
            push_unique_key(&mut keys, &mut seen, token);
        }

        // b) x-api-key: <token> / x-goog-api-key: <token>
        for header in ["x-api-key:", "x-goog-api-key:"] {
            if let Some(pos) = lower.find(header) {
                let after = line[pos + header.len()..].trim_start();
                let token = after
                    .split(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '`' | ',' | ';'))
                    .next()
                    .unwrap_or("");
                push_unique_key(&mut keys, &mut seen, token);
            }
        }

        // c) .env assignments: *_API_KEY=<val> or API_KEY=<val> or *_AUTH_TOKEN=<val>
        let trimmed = line.trim();
        let stripped_export = trimmed
            .strip_prefix("export ")
            .unwrap_or(trimmed)
            .trim_start();
        if let Some((lhs, rhs)) = stripped_export.split_once('=') {
            let var = lhs.trim().to_ascii_uppercase();
            if var == "API_KEY"
                || var.ends_with("_API_KEY")
                || var.ends_with("_AUTH_TOKEN")
                || var == "OPENAI_KEY"
            {
                let val = rhs.trim();
                // Strip inline comment only if unquoted
                let val = if val.starts_with('"') || val.starts_with('\'') {
                    val
                } else {
                    val.split('#').next().unwrap_or(val).trim()
                };
                push_unique_key(&mut keys, &mut seen, val);
            }
        }

        // d) Labeled key lines (`Key: ...`, `API Key: ...`, `Token: ...`, `密钥: ...`)
        if let Some(labeled) = extract_labeled_key_from_line(line) {
            push_unique_key(&mut keys, &mut seen, &labeled);
        }

        // e) Standalone sk- / AIza / AQ. / gsk_ / xai- / nvapi- / hf_ tokens
        let bytes = line.as_bytes();
        let mut idx = 0;
        while idx < bytes.len() {
            if line[idx..].starts_with("sk-") && is_word_boundary_before(line, idx) {
                let rest = &line[idx + 3..];
                let len: usize = rest
                    .chars()
                    .take_while(|&c| is_key_char(c))
                    .map(char::len_utf8)
                    .sum();
                if len >= 12 {
                    let token = &line[idx..idx + 3 + len];
                    push_unique_key(&mut keys, &mut seen, token);
                    idx += 3 + len;
                    continue;
                }
            } else if line[idx..].starts_with("AIza") && is_word_boundary_before(line, idx) {
                let rest = &line[idx + 4..];
                let len: usize = rest
                    .chars()
                    .take_while(|&c| is_aiza_char(c))
                    .map(char::len_utf8)
                    .sum();
                if len >= 20 {
                    let token = &line[idx..idx + 4 + len];
                    push_unique_key(&mut keys, &mut seen, token);
                    idx += 4 + len;
                    continue;
                }
            } else if line[idx..].starts_with("AQ.") && is_word_boundary_before(line, idx) {
                let rest = &line[idx + 3..];
                let len: usize = rest
                    .chars()
                    .take_while(|&c| is_aiza_char(c))
                    .map(char::len_utf8)
                    .sum();
                if len >= 20 {
                    let token = &line[idx..idx + 3 + len];
                    push_unique_key(&mut keys, &mut seen, token);
                    idx += 3 + len;
                    continue;
                }
            } else if let Some((prefix, min_rest, alnum_only)) = [
                ("nvapi-", 16usize, false),
                ("xai-", 16usize, false),
                ("gsk_", 16usize, true),
                ("hf_", 16usize, true),
            ]
            .into_iter()
            .find(|(p, _, _)| line[idx..].starts_with(p))
            {
                if is_word_boundary_before(line, idx) {
                    let rest = &line[idx + prefix.len()..];
                    let len: usize = rest
                        .chars()
                        .take_while(|&c| {
                            if alnum_only {
                                c.is_ascii_alphanumeric()
                            } else {
                                is_aiza_char(c)
                            }
                        })
                        .map(char::len_utf8)
                        .sum();
                    if len >= min_rest {
                        let token = &line[idx..idx + prefix.len() + len];
                        push_unique_key(&mut keys, &mut seen, token);
                        idx += prefix.len() + len;
                        continue;
                    }
                }
            }
            // Advance by one UTF-8 character
            if let Some(ch) = line[idx..].chars().next() {
                idx += ch.len_utf8();
            } else {
                break;
            }
        }

        // f) Generalized prefixed high-entropy keys (e.g. `dahl_...`, `fw_...`, `pplx-...`, `tgp_v1_...`)
        for raw_tok in line.split(|c: char| {
            c.is_whitespace()
                || matches!(
                    c,
                    '"' | '\''
                        | '`'
                        | '('
                        | ')'
                        | '['
                        | ']'
                        | '{'
                        | '}'
                        | '<'
                        | '>'
                        | ','
                        | ';'
                        | '\\'
                )
        }) {
            if raw_tok.is_empty() || raw_tok.contains("://") || raw_tok.contains('/') {
                continue;
            }
            if raw_tok.contains(':') || raw_tok.contains('=') {
                for sub in raw_tok.split([':', '=']) {
                    let cleaned = clean_key_candidate(sub);
                    if !cleaned.is_empty() && looks_like_prefixed_high_entropy_key(&cleaned) {
                        push_unique_key(&mut keys, &mut seen, &cleaned);
                    }
                }
            } else {
                let cleaned = clean_key_candidate(raw_tok);
                if !cleaned.is_empty() && looks_like_prefixed_high_entropy_key(&cleaned) {
                    push_unique_key(&mut keys, &mut seen, &cleaned);
                }
            }
        }

        // g) Contextual bare high-entropy tokens when paired with an endpoint URL
        if has_url {
            for raw_tok in line.split(|c: char| {
                c.is_whitespace()
                    || matches!(
                        c,
                        '"' | '\''
                            | '`'
                            | '('
                            | ')'
                            | '['
                            | ']'
                            | '{'
                            | '}'
                            | '<'
                            | '>'
                            | ','
                            | ';'
                            | '\\'
                    )
            }) {
                if raw_tok.is_empty() || raw_tok.contains("://") || raw_tok.contains('/') {
                    continue;
                }
                let cleaned = clean_key_candidate(raw_tok);
                if !cleaned.is_empty() && looks_like_bare_high_entropy_key(&cleaned) {
                    push_unique_key(&mut keys, &mut seen, &cleaned);
                }
            }
        }
    }

    keys
}

/// Step 4: extract first `http(s)://` URL, handle `#` rawUrlMode, and strip
/// known endpoint suffixes to determine normalized `baseUrl` and `protocolHint`.
fn extract_and_normalize_url(
    text: &str,
) -> (Option<String>, bool, Option<ProtocolKind>, Option<String>) {
    let start = match (text.find("https://"), text.find("http://")) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    };
    let Some(start) = start else {
        return (None, false, None, None);
    };

    let slice = &text[start..];
    let mut end = slice.len();
    for (idx, c) in slice.char_indices() {
        if c.is_whitespace()
            || matches!(
                c,
                '"' | '\''
                    | '`'
                    | '<'
                    | '>'
                    | '('
                    | ')'
                    | '['
                    | ']'
                    | '{'
                    | '}'
                    | '\\'
                    | ','
                    | ';'
                    | '，'
                    | '。'
                    | '；'
                    | '！'
                    | '？'
                    | '）'
                    | '】'
                    | '》'
                    | '、'
            )
        {
            end = idx;
            break;
        }
    }

    let raw_url = slice[..end].trim_end_matches(|c: char| {
        matches!(c, '.' | ',' | ';' | ':' | '!' | '?' | '\'' | '"' | ')')
    });

    if raw_url.len() <= "https://".len() {
        return (None, false, None, None);
    }

    // Raw URL mode: ends with `#` -> keep path & suffix intact, remove only trailing `#`.
    if let Some(without_hash) = raw_url.strip_suffix('#') {
        if reqwest::Url::parse(without_hash).is_ok() {
            return (Some(without_hash.to_string()), true, None, None);
        }
        return (None, false, None, None);
    }

    // Strip ?query and #fragment
    let mut url = raw_url
        .split('#')
        .next()
        .unwrap_or(raw_url)
        .split('?')
        .next()
        .unwrap_or(raw_url)
        .trim_end_matches('/')
        .to_string();

    if reqwest::Url::parse(&url).is_err() {
        return (None, false, None, None);
    }

    let lower = url.to_ascii_lowercase();
    let mut protocol_hint = None;
    let mut candidate_model = None;

    // 1) /chat/completions -> strip that segment (keep /v1)
    if lower.ends_with("/chat/completions") {
        url.truncate(url.len() - "/chat/completions".len());
        protocol_hint = Some(ProtocolKind::OpenAiChat);
    }
    // 2) /responses -> strip that segment (keep /v1)
    else if lower.ends_with("/responses") {
        url.truncate(url.len() - "/responses".len());
        protocol_hint = Some(ProtocolKind::OpenAiResponses);
    }
    // 3) /v1/messages or /messages -> strip that segment
    else if lower.ends_with("/v1/messages") {
        url.truncate(url.len() - "/v1/messages".len());
        protocol_hint = Some(ProtocolKind::AnthropicMessages);
    } else if lower.ends_with("/messages") {
        url.truncate(url.len() - "/messages".len());
        protocol_hint = Some(ProtocolKind::AnthropicMessages);
    }
    // 4) Gemini model endpoint:
    //    /v1beta/models/<id>(?::(?:generateContent|streamGenerateContent))?
    //    or /v1/models/<id>:(?:generateContent|streamGenerateContent)
    else if let Some((prefix_len, model_id)) = match_gemini_model_url(&url, &lower) {
        url.truncate(prefix_len);
        protocol_hint = Some(ProtocolKind::GeminiNative);
        candidate_model = Some(model_id);
    }
    // 5) /v1beta/models
    else if lower.ends_with("/v1beta/models") {
        url.truncate(url.len() - "/v1beta/models".len());
        protocol_hint = Some(ProtocolKind::GeminiNative);
    }
    // 6) /models -> strip /models (keep /v1)
    else if lower.ends_with("/models") {
        url.truncate(url.len() - "/models".len());
    }

    let normalized = trim_trailing_slashes_preserving_scheme(&url);
    (Some(normalized), false, protocol_hint, candidate_model)
}

fn match_gemini_model_url(url: &str, lower: &str) -> Option<(usize, String)> {
    // Check /v1beta/models/<id>[:generateContent|:streamGenerateContent]
    if let Some(pos) = lower.find("/v1beta/models/") {
        let rest = &url[pos + "/v1beta/models/".len()..];
        if !rest.is_empty() && !rest.contains('/') {
            let model_id = strip_gemini_action(rest);
            if !model_id.is_empty() {
                return Some((pos, model_id.to_string()));
            }
        }
    }
    // Check /v1/models/<id>:(generateContent|streamGenerateContent)
    if let Some(pos) = lower.find("/v1/models/") {
        let rest = &url[pos + "/v1/models/".len()..];
        let rest_lower = &lower[pos + "/v1/models/".len()..];
        if !rest.contains('/')
            && (rest_lower.ends_with(":generatecontent")
                || rest_lower.ends_with(":streamgeneratecontent"))
        {
            let model_id = strip_gemini_action(rest);
            if !model_id.is_empty() {
                return Some((pos, model_id.to_string()));
            }
        }
    }
    None
}

fn strip_gemini_action(seg: &str) -> &str {
    let lower = seg.to_ascii_lowercase();
    if lower.ends_with(":streamgeneratecontent") {
        &seg[..seg.len() - ":streamgeneratecontent".len()]
    } else if lower.ends_with(":generatecontent") {
        &seg[..seg.len() - ":generatecontent".len()]
    } else {
        seg
    }
}

fn trim_trailing_slashes_preserving_scheme(url: &str) -> String {
    let mut s = url.to_string();
    while s.ends_with('/') && !s.ends_with("://") {
        s.pop();
    }
    s
}

/// High-confidence key prefix -> official provider endpoint inference (`CONTRACT.md` §3.4.4 4b).
/// Generic `sk-...` keys deliberately return `None` to avoid guessing or broadcasting secrets.
pub fn infer_provider_from_exclusive_key(
    key: &str,
) -> Option<(&'static str, &'static str, ProtocolKind)> {
    let k = key.trim();
    if k.starts_with("sk-ant-") {
        Some((
            "https://api.anthropic.com",
            "Anthropic",
            ProtocolKind::AnthropicMessages,
        ))
    } else if k.starts_with("AIza") || k.starts_with("AQ.") {
        Some((
            "https://generativelanguage.googleapis.com",
            "Google Gemini",
            ProtocolKind::GeminiNative,
        ))
    } else if k.starts_with("sk-or-v1-") {
        Some((
            "https://openrouter.ai/api/v1",
            "OpenRouter",
            ProtocolKind::OpenAiChat,
        ))
    } else if k.starts_with("sk-proj-") || k.starts_with("sk-svcacct-") {
        Some((
            "https://api.openai.com/v1",
            "OpenAI",
            ProtocolKind::OpenAiChat,
        ))
    } else if k.starts_with("gsk_") {
        Some((
            "https://api.groq.com/openai/v1",
            "Groq",
            ProtocolKind::OpenAiChat,
        ))
    } else if k.starts_with("xai-") {
        Some((
            "https://api.x.ai/v1",
            "xAI (Grok)",
            ProtocolKind::OpenAiChat,
        ))
    } else if k.starts_with("nvapi-") {
        Some((
            "https://integrate.api.nvidia.com/v1",
            "NVIDIA NIM",
            ProtocolKind::OpenAiChat,
        ))
    } else if k.starts_with("hf_") {
        Some((
            "https://router.huggingface.co/v1",
            "Hugging Face",
            ProtocolKind::OpenAiChat,
        ))
    } else {
        None
    }
}

/// Step 5: protocol hint fallback when URL path did not already determine it.
fn infer_protocol_fallback(
    text: &str,
    base_url: Option<&str>,
    api_keys: &[String],
) -> Option<ProtocolKind> {
    let lower = text.to_ascii_lowercase();
    let url_lower = base_url.unwrap_or("").to_ascii_lowercase();

    if lower.contains("x-api-key")
        || text.contains("ANTHROPIC_")
        || api_keys.iter().any(|k| k.starts_with("sk-ant-"))
        || url_lower.contains("api.anthropic.com")
    {
        return Some(ProtocolKind::AnthropicMessages);
    }

    if lower.contains("x-goog-api-key")
        || text.contains("GEMINI_API_KEY")
        || text.contains("GOOGLE_API_KEY")
        || api_keys
            .iter()
            .any(|k| k.starts_with("AIza") || k.starts_with("AQ."))
        || url_lower.contains("generativelanguage.googleapis.com")
    {
        return Some(ProtocolKind::GeminiNative);
    }

    if text.contains("OPENAI_BASE_URL") || text.contains("OPENAI_API_KEY") {
        return Some(ProtocolKind::OpenAiChat);
    }

    None
}

/// Step 6: vendor hint from explicit label line or known hostnames.
fn extract_vendor_hint(lines: &[String], base_url: Option<&str>) -> Option<String> {
    const LABELS: &[&str] = &["供应商", "提供商", "渠道", "平台", "vendor", "provider"];

    for line in lines {
        let trimmed = line.trim();
        if let Some((lhs, rhs)) = trimmed.split_once(':') {
            let key = lhs.trim().to_ascii_lowercase();
            if LABELS.iter().any(|l| *l == key) {
                let val = rhs
                    .trim()
                    .trim_matches(|c: char| matches!(c, '"' | '\'' | '`'))
                    .trim();
                if !val.is_empty() {
                    return Some(val.to_string());
                }
            }
        }
    }

    let host = base_url.and_then(extract_host)?.to_ascii_lowercase();
    let host_no_port = strip_port_from_authority(&host);

    if host_no_port == "openrouter.ai" || host_no_port.ends_with(".openrouter.ai") {
        Some("OpenRouter".into())
    } else if host_no_port == "api.deepseek.com" || host_no_port == "deepseek.com" {
        Some("DeepSeek".into())
    } else if host_no_port == "api.openai.com" {
        Some("OpenAI".into())
    } else if host_no_port == "api.anthropic.com" {
        Some("Anthropic".into())
    } else if host_no_port == "generativelanguage.googleapis.com" {
        Some("Google Gemini".into())
    } else if host_no_port == "api.x.ai" {
        Some("xAI (Grok)".into())
    } else if host_no_port == "api.groq.com" {
        Some("Groq".into())
    } else if host_no_port == "integrate.api.nvidia.com" {
        Some("NVIDIA NIM".into())
    } else if host_no_port == "api.siliconflow.cn" || host_no_port == "api.siliconflow.com" {
        Some("SiliconFlow".into())
    } else if host_no_port == "dashscope.aliyuncs.com"
        || host_no_port == "dashscope-intl.aliyuncs.com"
    {
        Some("Qwen (DashScope)".into())
    } else if host_no_port == "api.mistral.ai" {
        Some("Mistral".into())
    } else if host_no_port == "router.huggingface.co"
        || host_no_port == "api-inference.huggingface.co"
    {
        Some("Hugging Face".into())
    } else if host_no_port == "api.moonshot.cn" || host_no_port == "api.moonshot.ai" {
        Some("Moonshot (Kimi)".into())
    } else if host_no_port == "open.bigmodel.cn" {
        Some("Zhipu (GLM)".into())
    } else if host == "127.0.0.1:11434" || host == "localhost:11434" {
        Some("Ollama".into())
    } else if host == "127.0.0.1:1234" || host == "localhost:1234" {
        Some("LM Studio".into())
    } else {
        None
    }
}

fn is_valid_model_token(tok: &str, api_key_set: &HashSet<&str>) -> bool {
    if tok.is_empty() || tok.len() > 160 {
        return false;
    }
    if tok.starts_with("http://")
        || tok.starts_with("https://")
        || tok.starts_with("sk-")
        || tok.starts_with("AIza")
        || tok.starts_with("AQ.")
        || tok.starts_with("gsk_")
        || tok.starts_with("xai-")
        || tok.starts_with("nvapi-")
        || tok.starts_with("hf_")
        || api_key_set.contains(tok)
    {
        return false;
    }
    tok.chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/' | ':' | '@'))
        && tok
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphanumeric())
}

fn clean_model_token(raw: &str) -> &str {
    raw.trim()
        .trim_matches(|c: char| matches!(c, '"' | '\'' | '`' | ',' | ';' | '(' | ')' | '[' | ']'))
}

fn push_unique_model(
    models: &mut Vec<String>,
    seen: &mut HashSet<String>,
    raw: &str,
    api_key_set: &HashSet<&str>,
) {
    let cleaned = clean_model_token(raw);
    if is_valid_model_token(cleaned, api_key_set) && seen.insert(cleaned.to_string()) {
        models.push(cleaned.to_string());
    }
}

/// Step 7: extract candidate models in order of appearance, deduplicated.
fn extract_candidate_models(
    lines: &[String],
    joined: &str,
    url_candidate: Option<String>,
    api_keys: &[String],
) -> Vec<String> {
    let mut models = Vec::new();
    let mut seen = HashSet::new();
    let api_key_set: HashSet<&str> = api_keys.iter().map(String::as_str).collect();

    if let Some(m) = url_candidate {
        push_unique_model(&mut models, &mut seen, &m, &api_key_set);
    }

    // Extract JSON `"model": "..."` occurrences
    extract_json_model_fields(joined, &mut models, &mut seen, &api_key_set);

    for line in lines {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        // a) (OPENAI_|ANTHROPIC_|GEMINI_)?MODEL[:=]...
        if let Some(val) = match_model_kv_line(trimmed) {
            push_unique_model(&mut models, &mut seen, val, &api_key_set);
            continue;
        }

        // b) Bullet / status lines: ✅ / ❌ / - / * / • <token>
        if let Some(rest) = strip_model_bullet(trimmed) {
            // Avoid cURL flags like `-H "..."` or `-d '...'`
            let first = rest.split_whitespace().next().unwrap_or("");
            let cleaned = clean_model_token(first);
            if cleaned.contains('-')
                || cleaned.contains('/')
                || cleaned.contains('.')
                || cleaned.contains(':')
            {
                push_unique_model(&mut models, &mut seen, cleaned, &api_key_set);
            }
            continue;
        }

        // c) Numbered list lines: `^\s*\d+[.)、]\s*<token>`
        if let Some(rest) = strip_numbered_prefix(trimmed) {
            let first = rest.split_whitespace().next().unwrap_or("");
            let cleaned = clean_model_token(first);
            if cleaned.contains('-')
                || cleaned.contains('/')
                || cleaned.contains('.')
                || cleaned.contains(':')
            {
                push_unique_model(&mut models, &mut seen, cleaned, &api_key_set);
            }
        }
    }

    models
}

fn extract_json_model_fields(
    text: &str,
    models: &mut Vec<String>,
    seen: &mut HashSet<String>,
    api_key_set: &HashSet<&str>,
) {
    let needle = "\"model\"";
    let mut offset = 0;
    while let Some(pos) = text[offset..].find(needle) {
        let after_key = &text[offset + pos + needle.len()..];
        let after_ws = after_key.trim_start();
        if let Some(after_colon) = after_ws.strip_prefix(':') {
            let after_colon = after_colon.trim_start();
            if let Some(after_quote) = after_colon.strip_prefix('"') {
                if let Some(end_quote) = after_quote.find('"') {
                    let val = &after_quote[..end_quote];
                    push_unique_model(models, seen, val, api_key_set);
                }
            }
        }
        offset += pos + needle.len();
    }
}

fn match_model_kv_line(trimmed: &str) -> Option<&str> {
    let stripped = trimmed
        .strip_prefix("export ")
        .unwrap_or(trimmed)
        .trim_start();
    let sep_idx = stripped.find([':', '='])?;
    let lhs = stripped[..sep_idx].trim().to_ascii_uppercase();
    if matches!(
        lhs.as_str(),
        "MODEL" | "OPENAI_MODEL" | "ANTHROPIC_MODEL" | "GEMINI_MODEL"
    ) {
        let rhs = stripped[sep_idx + 1..].trim();
        let val = rhs.split_whitespace().next().unwrap_or("");
        return Some(val);
    }
    None
}

fn strip_model_bullet(trimmed: &str) -> Option<&str> {
    for prefix in ["✅", "❌", "•"] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            return Some(rest.trim_start());
        }
    }
    // For `-` and `*`, require whitespace immediately after so `-H` / `-d` / `--flag` are ignored.
    if let Some(rest) = trimmed.strip_prefix("- ") {
        return Some(rest.trim_start());
    }
    if let Some(rest) = trimmed.strip_prefix("* ") {
        return Some(rest.trim_start());
    }
    None
}

fn strip_numbered_prefix(trimmed: &str) -> Option<&str> {
    let digit_len = trimmed.bytes().take_while(|b| b.is_ascii_digit()).count();
    if digit_len == 0 {
        return None;
    }
    let after_digits = &trimmed[digit_len..];
    let rest = after_digits
        .strip_prefix('.')
        .or_else(|| after_digits.strip_prefix(')'))
        .or_else(|| after_digits.strip_prefix('、'))?;
    Some(rest.trim_start())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn golden_parser_fixtures_all_pass() {
        #[derive(serde::Deserialize)]
        struct Fixture {
            name: String,
            input: String,
            expected: ParsedEndpointInput,
        }

        let raw = include_str!("../../../../fixtures/tester_parser_fixtures.json");
        let fixtures: Vec<Fixture> = serde_json::from_str(raw).expect("valid fixture json");
        assert_eq!(fixtures.len(), 24, "expected 24 golden parser fixtures");

        for fixture in fixtures {
            let actual = parse_endpoint_input(&fixture.input);
            assert_eq!(
                actual, fixture.expected,
                "fixture `{}` mismatch",
                fixture.name
            );
        }
    }

    #[test]
    fn peek_clipboard_redacts_keys_and_detects_local_or_keyed() {
        let peek =
            peek_clipboard_text("API: https://jojocode.com/v1\nkey: sk-secretKeyValue1234567890");
        assert!(peek.detected);
        assert_eq!(peek.host.as_deref(), Some("jojocode.com"));
        assert_eq!(peek.key_count, 1);

        let local = peek_clipboard_text("http://127.0.0.1:11434/v1");
        assert!(local.detected);
        assert_eq!(local.vendor_hint.as_deref(), Some("Ollama"));
        assert_eq!(local.key_count, 0);

        let bare_gemini = peek_clipboard_text("AIzaSyBareGeminiClipboardTest1234567890ab");
        assert!(bare_gemini.detected);
        assert_eq!(
            bare_gemini.host.as_deref(),
            Some("generativelanguage.googleapis.com")
        );
        assert_eq!(bare_gemini.vendor_hint.as_deref(), Some("Google Gemini"));
        assert_eq!(bare_gemini.protocol_hint, Some(ProtocolKind::GeminiNative));
        assert_eq!(bare_gemini.key_count, 1);

        let bare_gemini_aq =
            peek_clipboard_text("AQ.Ab8RN6BareGeminiClipboardTest1234567890abcdef");
        assert!(bare_gemini_aq.detected);
        assert_eq!(
            bare_gemini_aq.host.as_deref(),
            Some("generativelanguage.googleapis.com")
        );
        assert_eq!(bare_gemini_aq.vendor_hint.as_deref(), Some("Google Gemini"));
        assert_eq!(
            bare_gemini_aq.protocol_hint,
            Some(ProtocolKind::GeminiNative)
        );
        assert_eq!(bare_gemini_aq.key_count, 1);

        let bare_generic_sk = peek_clipboard_text("sk-genericAmbiguousKey1234567890");
        assert!(!bare_generic_sk.detected);
        assert_eq!(bare_generic_sk.host, None);

        let random_url = peek_clipboard_text("Check out https://example.com/docs");
        assert!(!random_url.detected);
        assert_eq!(random_url.host, None);

        let custom_prefix_pair = peek_clipboard_text(
            "https://inference.example.global\ndahl_FakeFixtureKey7aB9cD2eF4gH6iJ8kL0mN",
        );
        assert!(custom_prefix_pair.detected);
        assert_eq!(
            custom_prefix_pair.host.as_deref(),
            Some("inference.example.global")
        );
        assert_eq!(custom_prefix_pair.key_count, 1);

        let bare_custom_prefix = peek_clipboard_text("dahl_FakeFixtureKey7aB9cD2eF4gH6iJ8kL0mN");
        assert!(!bare_custom_prefix.detected);
        assert_eq!(bare_custom_prefix.host, None);

        let uppercase_and_sameline =
            peek_clipboard_text("https://inference.example.global DAHL_AbCdEfGhIjKlMnOpQrStUvWxYz");
        assert!(uppercase_and_sameline.detected);
        assert_eq!(
            uppercase_and_sameline.host.as_deref(),
            Some("inference.example.global")
        );
        assert_eq!(uppercase_and_sameline.key_count, 1);

        let sameline_uuid = peek_clipboard_text(
            "https://ark.example.com/api/v3 12345678-90ab-4cde-8f01-23456789abcd",
        );
        assert!(sameline_uuid.detected);
        assert_eq!(sameline_uuid.host.as_deref(), Some("ark.example.com"));
        assert_eq!(sameline_uuid.key_count, 1);
    }
}
