//! `modelprobe test <url> [key]` CLI subcommand reusing `modelprobe-core::tester`.

use std::collections::HashMap;
use std::sync::Arc;

use anyhow::{bail, Result};
use clap::{Args as ClapArgs, ValueEnum};
use modelprobe_core::tester::{
    build_tester_http_client_with_proxy, discover_endpoint, format_u64_commas,
    infer_provider_tier_from_results, is_image_gen_name, is_tts_name, mask_api_key,
    parse_endpoint_input, run_probe_batch_with_protocols, BatchProbeOptions, CapabilityKey,
    DetectEndpointRequest, DetectedEndpoint, DiscoveredModel, NoopProbeProgressObserver,
    ProbeModelResult, ProbeModelStatus, ProbeProfile, ProtocolKind, ProviderTierInfo, ProxyConfig,
    ProxyMode, SecretString, TierProvider,
};
use tokio::sync::watch;
use uuid::Uuid;

#[derive(ClapArgs, Debug)]
pub struct TestCommandArgs {
    /// Endpoint base URL (or full endpoint URL; suffix `#` enables raw URL mode).
    pub url: String,

    /// Optional API key (omit for local keyless endpoints like Ollama / LM Studio).
    #[arg(env = "MODELPROBE_KEY")]
    pub key: Option<String>,

    /// Comma-separated model IDs to test. If omitted, discovered non-skipped models are tested.
    #[arg(long, value_delimiter = ',')]
    pub models: Option<Vec<String>>,

    /// Probe profile.
    #[arg(long, value_enum, default_value_t = ProfileArg::Identity)]
    pub profile: ProfileArg,

    /// Custom prompt (used when `--profile custom`).
    #[arg(long)]
    pub custom_prompt: Option<String>,

    /// Protocol to use (`auto` runs zero-token discovery first).
    #[arg(long, value_enum, default_value_t = ProtocolArg::Auto)]
    pub protocol: ProtocolArg,

    /// Output report format.
    #[arg(long, value_enum, default_value_t = FormatArg::Telegram)]
    pub format: FormatArg,

    /// Bounded concurrent probes (clamped to 1..=8).
    #[arg(long, default_value_t = 3)]
    pub concurrency: usize,

    /// Include full plaintext API key in output (default: masked).
    #[arg(long, default_value_t = false)]
    pub full_key: bool,

    /// Prompt language (`en` or `zh-CN`).
    #[arg(long, default_value = "en")]
    pub language: String,

    /// Optional HTTP / HTTPS / SOCKS5 proxy URL (e.g. `http://127.0.0.1:7890` or `socks5h://127.0.0.1:7890`).
    #[arg(long, env = "MODELPROBE_PROXY")]
    pub proxy: Option<String>,

    /// Wire-client identity override (User-Agent) for relays that whitelist
    /// mainstream Coding CLIs, e.g. `claude-cli/2.1.337` or `codex_cli_rs/0.175.0`.
    /// Omit for the transparent `ModelProbe/<version>` default.
    #[arg(long, env = "MODELPROBE_CLIENT_IDENTITY")]
    pub client_identity: Option<String>,

    /// Also treat a model that answers as a different model (mismatch) as a
    /// failure for the exit code.
    #[arg(long, default_value_t = false)]
    pub strict: bool,

    /// Include discovered Image Generation and TTS models in automatic batch probing
    /// (skipped by default unless explicitly listed in `--models`).
    #[arg(long, default_value_t = false)]
    pub include_media: bool,
}

/// What the probe run found, for the process exit code.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TestOutcome {
    /// Every probed model passed.
    AllPassed,
    /// At least one model failed (or mismatched under `--strict`).
    SomeFailed,
}

/// Decides the outcome from the probe results.
pub fn outcome_of(results: &[ProbeModelResult], strict: bool) -> TestOutcome {
    let failed = results
        .iter()
        .any(|r| r.status != ProbeModelStatus::Passed || (strict && r.model_mismatch));
    if failed {
        TestOutcome::SomeFailed
    } else {
        TestOutcome::AllPassed
    }
}

#[derive(Debug, Clone, Copy, ValueEnum)]
pub enum ProfileArg {
    Identity,
    Ping,
    Deep,
    Custom,
}

impl From<ProfileArg> for ProbeProfile {
    fn from(value: ProfileArg) -> Self {
        match value {
            ProfileArg::Identity => Self::Identity,
            ProfileArg::Ping => Self::Ping,
            ProfileArg::Deep => Self::Deep,
            ProfileArg::Custom => Self::Custom,
        }
    }
}

#[derive(Debug, Clone, Copy, ValueEnum)]
pub enum ProtocolArg {
    Auto,
    OpenaiChat,
    OpenaiResponses,
    Anthropic,
    Gemini,
}

impl ProtocolArg {
    fn to_protocol_hint(self) -> Option<ProtocolKind> {
        match self {
            Self::Auto => None,
            Self::OpenaiChat => Some(ProtocolKind::OpenAiChat),
            Self::OpenaiResponses => Some(ProtocolKind::OpenAiResponses),
            Self::Anthropic => Some(ProtocolKind::AnthropicMessages),
            Self::Gemini => Some(ProtocolKind::GeminiNative),
        }
    }
}

#[derive(Debug, Clone, Copy, ValueEnum)]
pub enum FormatArg {
    Telegram,
    Markdown,
    Json,
}

pub async fn run_test_command(args: TestCommandArgs) -> Result<TestOutcome> {
    let parsed = parse_endpoint_input(&args.url);
    let base_url = parsed
        .base_url
        .clone()
        .unwrap_or_else(|| args.url.trim().to_string());
    let raw_url_mode = parsed.raw_url_mode;

    let secret = args
        .key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(SecretString::new)
        .or_else(|| {
            parsed
                .api_keys
                .first()
                .map(|k| SecretString::new(k.as_str()))
        });

    let explicit_protocol = args.protocol.to_protocol_hint();
    let protocol_hint = explicit_protocol.or(parsed.protocol_hint);

    let proxy_cfg = match args
        .proxy
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(url) => ProxyConfig {
            mode: ProxyMode::Custom,
            url: url.to_string(),
            bypass_local: true,
        },
        None => ProxyConfig::default(),
    };
    let http = build_tester_http_client_with_proxy(&proxy_cfg)?;
    let client_identity = args
        .client_identity
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let (mut detected, balance) = discover_endpoint(
        &http,
        DetectEndpointRequest {
            base_url: base_url.clone(),
            raw_url_mode,
            secret: secret.clone(),
            protocol_hint,
            vendor_hint: parsed.vendor_hint.clone(),
            candidate_models: parsed.candidate_models.clone(),
            client_identity: client_identity.clone(),
        },
    )
    .await?;

    let model_protocols = if explicit_protocol.is_none() {
        detected.model_protocol_overrides()
    } else {
        Default::default()
    };
    let default_protocol = explicit_protocol.unwrap_or(detected.preferred_protocol);

    let target_models: Vec<String> = match args.models {
        Some(list) => list
            .into_iter()
            .map(|m| m.trim().to_string())
            .filter(|m| !m.is_empty())
            .collect(),
        None => detected
            .models
            .iter()
            .filter(|m| {
                !m.skip_batch_by_default
                    || (args.include_media && (is_image_gen_name(&m.id) || is_tts_name(&m.id)))
            })
            .map(|m| m.id.clone())
            .collect(),
    };

    let Some(first) = target_models.first() else {
        bail!("no models discovered or specified; pass --models <id1,id2>");
    };
    let route = |id: &String| model_protocols.get(id).copied().unwrap_or(default_protocol);
    let first_protocol = route(first);
    let active_protocol = if target_models.iter().all(|id| route(id) == first_protocol) {
        first_protocol
    } else {
        default_protocol
    };

    let profile: ProbeProfile = args.profile.into();
    let active_capabilities = if profile == ProbeProfile::Deep {
        vec![
            CapabilityKey::Vision,
            CapabilityKey::Tools,
            CapabilityKey::Reasoning,
            CapabilityKey::StructuredOutput,
        ]
    } else {
        Vec::new()
    };

    let (_cancel_tx, cancel_rx) = watch::channel(false);
    let batch = run_probe_batch_with_protocols(
        &http,
        BatchProbeOptions {
            run_id: Uuid::new_v4().to_string(),
            base_url: detected.normalized_base_url.clone(),
            raw_url_mode: detected.raw_url_mode,
            secret: secret.clone(),
            protocol: active_protocol,
            models: target_models,
            profile,
            custom_prompt: args.custom_prompt.clone(),
            concurrency: args.concurrency.clamp(1, 8),
            language: args.language.clone(),
            active_capabilities,
            client_identity,
        },
        model_protocols,
        cancel_rx,
        Arc::new(NoopProbeProgressObserver),
    );
    let (results, balance) = tokio::join!(batch, balance);
    detected.balance = balance;

    let display_key = secret.as_ref().map(|s| {
        if args.full_key {
            s.expose().to_string()
        } else {
            mask_api_key(s.expose())
        }
    });

    let provider_tier = infer_provider_tier_from_results(
        &results,
        Some(&detected.normalized_base_url),
        detected.vendor_hint.as_deref(),
        secret.as_ref().map(SecretString::expose),
    );

    let rendered = match args.format {
        FormatArg::Json => serde_json::to_string_pretty(&serde_json::json!({
            "endpoint": detected,
            "protocol": active_protocol,
            "key": display_key,
            "providerTier": provider_tier,
            "results": results,
        }))?,
        FormatArg::Telegram => format_telegram_report(
            &detected,
            active_protocol,
            display_key.as_deref(),
            provider_tier.as_ref(),
            &results,
        ),
        FormatArg::Markdown => format_markdown_report(
            &detected,
            active_protocol,
            display_key.as_deref(),
            provider_tier.as_ref(),
            &results,
        ),
    };

    println!("{rendered}");
    Ok(outcome_of(&results, args.strict))
}

fn format_tier_line_suffix(tier: &ProviderTierInfo) -> String {
    match tier.provider {
        TierProvider::Anthropic => match (tier.rpm, tier.itpm, tier.otpm) {
            (Some(rpm), Some(itpm), Some(otpm)) => format!(
                " ({} RPM / {} ITPM / {} OTPM · {})",
                format_u64_commas(rpm),
                format_u64_commas(itpm),
                format_u64_commas(otpm),
                tier.model_id
            ),
            _ => format!(" ({})", tier.model_id),
        },
        TierProvider::OpenAi => match (tier.rpm, tier.tpm) {
            (Some(rpm), Some(tpm)) => format!(
                " ({} RPM / {} TPM · {})",
                format_u64_commas(rpm),
                format_u64_commas(tpm),
                tier.model_id
            ),
            _ => format!(" ({})", tier.model_id),
        },
    }
}

fn report_protocols(results: &[ProbeModelResult], default: ProtocolKind) -> (String, bool) {
    let mut names = Vec::new();
    for r in results {
        let name = r.protocol.display_name();
        if !names.contains(&name) {
            names.push(name);
        }
    }
    if names.is_empty() {
        names.push(default.display_name());
    }
    (names.join(" / "), names.len() > 1)
}

fn format_telegram_report(
    detected: &DetectedEndpoint,
    protocol: ProtocolKind,
    key: Option<&str>,
    provider_tier: Option<&ProviderTierInfo>,
    results: &[ProbeModelResult],
) -> String {
    let mut out = String::new();
    if let Some(vendor) = &detected.vendor_hint {
        out.push_str(&format!("供应商: {vendor}\n"));
    }
    out.push_str(&format!("API: {}\n", detected.normalized_base_url));
    if let Some(k) = key {
        out.push_str(&format!("key: {k}\n"));
    }
    let (protocols, mixed) = report_protocols(results, protocol);
    out.push_str(&format!("协议: {protocols}\n"));
    if let Some(tier) = provider_tier {
        out.push_str(&format!(
            "{}: {}{}\n",
            tier.provider.label_zh(),
            tier.tier.display_zh(),
            format_tier_line_suffix(tier)
        ));
    }
    if let Some(bal) = &detected.balance {
        if let Some(raw) = &bal.raw_text {
            out.push_str(&format!("余额: {raw}\n"));
        }
    }
    out.push_str("测试顺序\n");
    for r in results {
        let icon = if r.status == ProbeModelStatus::Passed {
            "✅"
        } else {
            "❌"
        };
        let timing = match r.ttft_ms {
            Some(ttft) => format!("TTFT {ttft}ms / {}ms", r.total_ms),
            None => format!("{}ms", r.total_ms),
        };
        let extra = if r.status == ProbeModelStatus::Passed && r.model_mismatch {
            format!(
                " ⚠️ 实际返回: {}",
                r.returned_model.as_deref().unwrap_or("unknown")
            )
        } else if let Some(err) = &r.error_detail {
            format!(" ({err})")
        } else {
            String::new()
        };
        let route = if mixed {
            format!(" · {}", r.protocol.display_name())
        } else {
            String::new()
        };
        out.push_str(&format!("{icon} {} ({timing}{route}){extra}\n", r.model_id));
    }

    let replies: Vec<&ProbeModelResult> = results
        .iter()
        .filter(|r| r.reply_preview.is_some())
        .collect();
    if !replies.is_empty() {
        out.push_str("模型返回\n");
        for r in replies {
            out.push_str(&format!("{}\n", r.model_id));
            if let Some(preview) = &r.reply_preview {
                out.push_str(&format!("{preview}\n"));
            }
        }
    }

    if !detected.models.is_empty() {
        let by_model: HashMap<_, _> = results.iter().map(|r| (r.model_id.as_str(), r)).collect();
        out.push_str(&format!("模型列表 (共 {} 个)\n", detected.models.len()));
        for (i, m) in detected.models.iter().enumerate() {
            let status_mark = by_model
                .get(m.id.as_str())
                .map(|r| {
                    if r.status == ProbeModelStatus::Passed {
                        " ✅"
                    } else {
                        " ❌"
                    }
                })
                .unwrap_or("");
            let emojis = format_capability_emojis(m);
            if emojis.is_empty() {
                out.push_str(&format!("{}. {}{}\n", i + 1, m.id, status_mark));
            } else {
                out.push_str(&format!("{}. {}{} {}\n", i + 1, m.id, status_mark, emojis));
            }
        }
    }

    out.trim_end().to_string()
}

fn format_markdown_report(
    detected: &DetectedEndpoint,
    protocol: ProtocolKind,
    key: Option<&str>,
    provider_tier: Option<&ProviderTierInfo>,
    results: &[ProbeModelResult],
) -> String {
    let mut out = String::new();
    out.push_str("# Endpoint Lab Report\n\n");
    if let Some(vendor) = &detected.vendor_hint {
        out.push_str(&format!("- **Vendor**: {vendor}\n"));
    }
    out.push_str(&format!("- **API**: `{}`\n", detected.normalized_base_url));
    if let Some(k) = key {
        out.push_str(&format!("- **Key**: `{k}`\n"));
    }
    let (protocols, mixed) = report_protocols(results, protocol);
    out.push_str(&format!("- **Protocol**: {protocols}\n"));
    if let Some(tier) = provider_tier {
        out.push_str(&format!(
            "- **{}**: {}{}\n",
            tier.provider.label_en(),
            tier.tier.display_en(),
            format_tier_line_suffix(tier)
        ));
    }
    out.push('\n');

    out.push_str("| Model | Status | TTFT | Total | TPS | Returned Model | Preview / Error |\n");
    out.push_str("|---|---|---:|---:|---:|---|---|\n");
    for r in results {
        let status = match (r.status == ProbeModelStatus::Passed, r.model_mismatch) {
            (true, true) => "PASS ⚠️ mismatch",
            (true, false) => "PASS",
            (false, _) => "FAIL",
        };
        let ttft = r
            .ttft_ms
            .map(|ms| format!("{ms}ms"))
            .unwrap_or_else(|| "-".into());
        let total = format!("{}ms", r.total_ms);
        let tps = r
            .tokens_per_sec
            .map(|v| format!("{v:.1}"))
            .unwrap_or_else(|| "-".into());
        let ret = r.returned_model.as_deref().unwrap_or("-");
        let note = r
            .reply_preview
            .as_deref()
            .or(r.error_detail.as_deref())
            .unwrap_or("-")
            .replace('|', "\\|");
        let route = if mixed {
            format!(" · {}", r.protocol.display_name())
        } else {
            String::new()
        };
        out.push_str(&format!(
            "| `{}` | {status}{route} | {ttft} | {total} | {tps} | `{ret}` | {note} |\n",
            r.model_id
        ));
    }

    out.trim_end().to_string()
}

fn format_capability_emojis(model: &DiscoveredModel) -> String {
    model
        .capabilities
        .iter()
        .map(|b| b.capability.emoji())
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn result(passed: bool, mismatch: bool) -> ProbeModelResult {
        serde_json::from_value(serde_json::json!({
            "modelId": "m",
            "protocol": "openaiChat",
            "status": if passed { "passed" } else { "failed" },
            "totalMs": 1,
            "modelMismatch": mismatch,
            "repetitionWarning": false,
            "activeProbes": [],
            "responseHeaders": {},
        }))
        .expect("minimal ProbeModelResult")
    }

    #[test]
    fn all_passed_only_when_every_model_passed() {
        assert_eq!(
            outcome_of(&[result(true, false), result(true, false)], false),
            TestOutcome::AllPassed
        );
        assert_eq!(
            outcome_of(&[result(true, false), result(false, false)], false),
            TestOutcome::SomeFailed
        );
    }

    #[test]
    fn mismatch_fails_only_under_strict() {
        let results = [result(true, true)];
        assert_eq!(outcome_of(&results, false), TestOutcome::AllPassed);
        assert_eq!(outcome_of(&results, true), TestOutcome::SomeFailed);
    }
}
