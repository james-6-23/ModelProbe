//! Provider usage tier inference from rate-limit response headers and error codes
//! for both **OpenAI** and **Anthropic**.
//!
//! Kept in lockstep with `src/lib/tester/providerTier.ts`.
//!
//! ## OpenAI thresholds (flagship model standard limits)
//! - `TPM >= 40,000,000` or `RPM >= 15,000` -> `Grow` (Tier 5)
//! - `TPM >= 4,000,000` or `RPM >= 10,000`  -> `Launch` (Tier 3–4)
//! - `TPM >= 1,000,000` or `RPM >= 5,000`   -> `Build` (Tier 1–2)
//! - Otherwise (when rate-limit headers exist) -> `FreeOrCustom`
//!
//! ## Anthropic thresholds (`anthropic-ratelimit-*` headers)
//! - `RPM > 10,000` or `ITPM > 10,000,000` or `OTPM > 2,000,000`   -> `AnthropicCustom`
//! - `RPM >= 10,000` or `ITPM >= 10,000,000` or `OTPM >= 2,000,000` -> `AnthropicScale`
//! - `RPM >= 5,000` or `ITPM >= 5,000,000` or `OTPM >= 1,000,000`   -> `AnthropicBuild`
//! - `RPM >= 1,000` or `ITPM >= 2,000,000` or `OTPM >= 400,000`     -> `AnthropicStart`
//! - Otherwise (when all 3 headers exist) -> `AnthropicEvaluation`

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::parser::extract_host;
use super::{ProbeModelResult, ProtocolKind};

// OpenAI thresholds
pub const GROW_TPM_THRESHOLD: u64 = 40_000_000;
pub const GROW_RPM_THRESHOLD: u64 = 15_000;
pub const LAUNCH_TPM_THRESHOLD: u64 = 4_000_000;
pub const LAUNCH_RPM_THRESHOLD: u64 = 10_000;
pub const BUILD_TPM_THRESHOLD: u64 = 1_000_000;
pub const BUILD_RPM_THRESHOLD: u64 = 5_000;

// Anthropic thresholds
pub const ANTHROPIC_SCALE_RPM_THRESHOLD: u64 = 10_000;
pub const ANTHROPIC_SCALE_ITPM_THRESHOLD: u64 = 10_000_000;
pub const ANTHROPIC_SCALE_OTPM_THRESHOLD: u64 = 2_000_000;
pub const ANTHROPIC_BUILD_RPM_THRESHOLD: u64 = 5_000;
pub const ANTHROPIC_BUILD_ITPM_THRESHOLD: u64 = 5_000_000;
pub const ANTHROPIC_BUILD_OTPM_THRESHOLD: u64 = 1_000_000;
pub const ANTHROPIC_START_RPM_THRESHOLD: u64 = 1_000;
pub const ANTHROPIC_START_ITPM_THRESHOLD: u64 = 2_000_000;
pub const ANTHROPIC_START_OTPM_THRESHOLD: u64 = 400_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TierProvider {
    OpenAi,
    Anthropic,
}

impl TierProvider {
    pub fn label_zh(self) -> &'static str {
        match self {
            Self::OpenAi => "OpenAI 等级",
            Self::Anthropic => "Anthropic 层级",
        }
    }

    pub fn label_en(self) -> &'static str {
        match self {
            Self::OpenAi => "OpenAI Tier",
            Self::Anthropic => "Anthropic Tier",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProviderTierKind {
    // OpenAI rate-limit tiers
    Grow,
    Launch,
    Build,
    FreeOrCustom,
    // Anthropic rate-limit tiers
    AnthropicCustom,
    AnthropicScale,
    AnthropicBuild,
    AnthropicStart,
    AnthropicEvaluation,
    // Error-based diagnostics
    RestrictedOrFree,
    Forbidden,
    BadRequestOrBalance,
    QuotaExhausted,
    SpendLimitExceeded,
    AuthInvalid,
}

impl ProviderTierKind {
    pub fn has_rate_limit_basis(self) -> bool {
        matches!(
            self,
            Self::Grow
                | Self::Launch
                | Self::Build
                | Self::FreeOrCustom
                | Self::AnthropicCustom
                | Self::AnthropicScale
                | Self::AnthropicBuild
                | Self::AnthropicStart
                | Self::AnthropicEvaluation
        )
    }

    pub fn display_zh(self) -> &'static str {
        match self {
            Self::Grow => "Grow (原 Tier 5)",
            Self::Launch => "Launch (原 Tier 3–4)",
            Self::Build => "Build (原 Tier 1–2)",
            Self::FreeOrCustom => "Free 或自定义 Project 限速",
            Self::AnthropicCustom => "Custom (大客户定制层级)",
            Self::AnthropicScale => "Scale",
            Self::AnthropicBuild => "Build",
            Self::AnthropicStart => "Start",
            Self::AnthropicEvaluation => "Evaluation (新账号评估期) 或 Workspace 自定义限速",
            Self::RestrictedOrFree => "无权访问模型 (疑似 Free 或项目权限受限)",
            Self::Forbidden => "无权访问或账号受限 (403)",
            Self::BadRequestOrBalance => "请求参数错误或余额不足 (400)",
            Self::QuotaExhausted => "余额耗尽",
            Self::SpendLimitExceeded => "达到消费上限 (429)",
            Self::AuthInvalid => "无效 API Key (401)",
        }
    }

    pub fn display_en(self) -> &'static str {
        match self {
            Self::Grow => "Grow (Tier 5)",
            Self::Launch => "Launch (Tier 3–4)",
            Self::Build => "Build (Tier 1–2)",
            Self::FreeOrCustom => "Free or Custom Project Limit",
            Self::AnthropicCustom => "Custom (Enterprise)",
            Self::AnthropicScale => "Scale",
            Self::AnthropicBuild => "Build",
            Self::AnthropicStart => "Start",
            Self::AnthropicEvaluation => "Evaluation or Custom Workspace Limit",
            Self::RestrictedOrFree => "No Model Access (Likely Free or Restricted)",
            Self::Forbidden => "Access Forbidden / Restricted (403)",
            Self::BadRequestOrBalance => "Bad Request or Low Credit Balance (400)",
            Self::QuotaExhausted => "Quota / Balance Exhausted",
            Self::SpendLimitExceeded => "Spend Limit Reached (429)",
            Self::AuthInvalid => "Invalid API Key (401)",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProviderTierWarning {
    QuotaExhausted,
    SpendLimitExceeded,
    SpendCapReached,
    RateLimited,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderTierInfo {
    pub provider: TierProvider,
    pub tier: ProviderTierKind,
    pub rpm: Option<u64>,
    pub tpm: Option<u64>,
    pub itpm: Option<u64>,
    pub otpm: Option<u64>,
    pub retry_after: Option<String>,
    pub model_id: String,
    pub http_status: Option<u16>,
    pub error_code: Option<String>,
    pub warning: Option<ProviderTierWarning>,
    pub from_flagship_model: bool,
}

/// Returns `true` when the endpoint, key prefix, or upstream headers indicate
/// the official OpenAI API (or a transparent proxy passing OpenAI headers).
pub fn is_openai_context(
    base_url: Option<&str>,
    vendor_hint: Option<&str>,
    api_key: Option<&str>,
    response_headers: Option<&BTreeMap<String, String>>,
) -> bool {
    if let Some(key) = api_key.map(str::trim) {
        if key.starts_with("sk-proj-") || key.starts_with("sk-svcacct-") {
            return true;
        }
    }

    if let Some(url) = base_url {
        if let Some(host) = extract_host(url) {
            let host_no_port = host.split(':').next().unwrap_or(&host).to_ascii_lowercase();
            if host_no_port == "api.openai.com" || host_no_port.ends_with(".openai.com") {
                return true;
            }
        }
    }

    if let Some(vendor) = vendor_hint {
        let lower = vendor.trim().to_ascii_lowercase();
        if lower == "openai" || lower.starts_with("openai ") || lower.starts_with("openai(") {
            return true;
        }
    }

    if let Some(headers) = response_headers {
        let has_openai_header = headers.keys().any(|k| {
            let lower = k.to_ascii_lowercase();
            matches!(
                lower.as_str(),
                "openai-organization"
                    | "openai-project"
                    | "openai-version"
                    | "openai-processing-ms"
            )
        });
        if has_openai_header {
            return true;
        }
    }

    false
}

/// Returns `true` when the endpoint, key prefix, or upstream headers indicate
/// the official Anthropic API (or a transparent proxy passing Anthropic headers).
pub fn is_anthropic_context(
    base_url: Option<&str>,
    vendor_hint: Option<&str>,
    api_key: Option<&str>,
    response_headers: Option<&BTreeMap<String, String>>,
) -> bool {
    if let Some(key) = api_key.map(str::trim) {
        if key.starts_with("sk-ant-") {
            return true;
        }
    }

    if let Some(url) = base_url {
        if let Some(host) = extract_host(url) {
            let host_no_port = host.split(':').next().unwrap_or(&host).to_ascii_lowercase();
            if host_no_port == "api.anthropic.com" || host_no_port.ends_with(".anthropic.com") {
                return true;
            }
        }
    }

    if let Some(vendor) = vendor_hint {
        let lower = vendor.trim().to_ascii_lowercase();
        if lower == "anthropic"
            || lower.starts_with("anthropic ")
            || lower.starts_with("anthropic(")
            || lower == "claude"
            || lower.starts_with("claude (anthropic")
            || lower.starts_with("claude(anthropic")
        {
            return true;
        }
    }

    if let Some(headers) = response_headers {
        let has_anthropic_header = headers.keys().any(|k| {
            let lower = k.to_ascii_lowercase();
            lower == "anthropic-organization-id" || lower.starts_with("anthropic-ratelimit-")
        });
        if has_anthropic_header {
            return true;
        }
    }

    false
}

/// Returns `true` when `model_id` is an OpenAI flagship text model whose
/// rate-limit headers align with OpenAI's standard tier thresholds.
pub fn is_flagship_openai_model(model_id: &str) -> bool {
    let lower = model_id
        .trim()
        .rsplit('/')
        .next()
        .unwrap_or(model_id)
        .to_ascii_lowercase();

    const NON_FLAGSHIP_MARKERS: &[&str] = &[
        "mini",
        "nano",
        "audio",
        "realtime",
        "transcribe",
        "tts",
        "whisper",
        "image",
        "dall-e",
        "embedding",
        "moderation",
        "search",
        "instruct",
    ];
    if NON_FLAGSHIP_MARKERS.iter().any(|m| lower.contains(m)) {
        return false;
    }

    lower == "gpt-6-astra"
        || lower.starts_with("gpt-6")
        || lower.starts_with("gpt-5")
        || lower.starts_with("gpt-4.1")
        || lower.starts_with("gpt-4o")
        || lower.starts_with("gpt-4.5")
}

pub fn is_standard_anthropic_model(model_id: &str) -> bool {
    let lower = model_id
        .trim()
        .rsplit('/')
        .next()
        .unwrap_or(model_id)
        .to_ascii_lowercase();
    lower.contains("claude-sonnet") || lower.contains("claude-opus") || lower.contains("claude-3-5")
}

fn model_rank(provider: TierProvider, model_id: &str) -> u8 {
    let lower = model_id
        .trim()
        .rsplit('/')
        .next()
        .unwrap_or(model_id)
        .to_ascii_lowercase();

    match provider {
        TierProvider::OpenAi => {
            if lower == "gpt-6-astra" {
                return 100;
            }
            if lower.starts_with("gpt-6") && is_flagship_openai_model(&lower) {
                return 90;
            }
            if lower.starts_with("gpt-5") && is_flagship_openai_model(&lower) {
                return 80;
            }
            if (lower.starts_with("gpt-4.1")
                || lower.starts_with("gpt-4o")
                || lower.starts_with("gpt-4.5"))
                && is_flagship_openai_model(&lower)
            {
                return 70;
            }
            if lower.starts_with("gpt-") {
                return 40;
            }
            10
        }
        TierProvider::Anthropic => {
            if lower == "claude-sonnet-4-6" {
                return 100;
            }
            if lower.contains("claude-sonnet") {
                return 90;
            }
            if lower.contains("claude-opus") {
                return 85;
            }
            if lower.contains("claude-haiku") {
                return 60;
            }
            if lower.contains("claude") {
                return 50;
            }
            10
        }
    }
}

fn get_header_str<'a>(headers: &'a BTreeMap<String, String>, target: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(target))
        .map(|(_, v)| v.trim())
        .filter(|s| !s.is_empty())
}

fn get_header_u64(headers: &BTreeMap<String, String>, target: &str) -> Option<u64> {
    get_header_str(headers, target).and_then(|v| v.replace(',', "").parse::<u64>().ok())
}

fn extract_error_code(response_body: Option<&str>, error_detail: Option<&str>) -> Option<String> {
    if let Some(body) = response_body {
        if let Ok(val) = serde_json::from_str::<Value>(body.trim()) {
            if let Some(code) = val
                .pointer("/error/code")
                .or_else(|| val.pointer("/error/type"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return Some(code.to_ascii_lowercase());
            }
        }
    }

    if let Some(detail) = error_detail {
        let lower = detail.to_ascii_lowercase();
        for known in [
            "insufficient_quota",
            "credit_balance_exhausted",
            "api_key_spend_limit_exceeded",
            "enforced_spend_limit_reached",
        ] {
            if lower.contains(known) {
                return Some(known.to_string());
            }
        }
    }

    None
}

fn classify_openai_429_warning(error_code: Option<&str>) -> Option<ProviderTierWarning> {
    match error_code? {
        "insufficient_quota" | "credit_balance_exhausted" => {
            Some(ProviderTierWarning::QuotaExhausted)
        }
        "api_key_spend_limit_exceeded" => Some(ProviderTierWarning::SpendLimitExceeded),
        _ => None,
    }
}

/// Infer Anthropic Tier from a single [`ProbeModelResult`].
pub fn infer_anthropic_tier_from_result(
    result: &ProbeModelResult,
    base_url: Option<&str>,
    vendor_hint: Option<&str>,
    api_key: Option<&str>,
) -> Option<ProviderTierInfo> {
    let has_anthropic_rl_headers = get_header_u64(
        &result.response_headers,
        "anthropic-ratelimit-requests-limit",
    )
    .is_some()
        || get_header_u64(
            &result.response_headers,
            "anthropic-ratelimit-input-tokens-limit",
        )
        .is_some()
        || get_header_u64(
            &result.response_headers,
            "anthropic-ratelimit-output-tokens-limit",
        )
        .is_some();

    if result.protocol != ProtocolKind::AnthropicMessages && !has_anthropic_rl_headers {
        return None;
    }

    let is_anthropic = is_anthropic_context(
        base_url,
        vendor_hint,
        api_key,
        Some(&result.response_headers),
    );
    if !is_anthropic {
        return None;
    }

    let rpm = get_header_u64(
        &result.response_headers,
        "anthropic-ratelimit-requests-limit",
    );
    let itpm = get_header_u64(
        &result.response_headers,
        "anthropic-ratelimit-input-tokens-limit",
    );
    let otpm = get_header_u64(
        &result.response_headers,
        "anthropic-ratelimit-output-tokens-limit",
    );
    let tpm = get_header_u64(&result.response_headers, "anthropic-ratelimit-tokens-limit");
    let retry_after = get_header_str(&result.response_headers, "retry-after").map(str::to_string);

    let combined_lower = format!(
        "{} {}",
        result.response_body.as_deref().unwrap_or(""),
        result.error_detail.as_deref().unwrap_or("")
    )
    .to_ascii_lowercase();

    let is_spend_cap =
        retry_after.is_none() && combined_lower.contains("enforced_spend_limit_reached");
    let error_code = if is_spend_cap {
        Some("enforced_spend_limit_reached".to_string())
    } else {
        extract_error_code(
            result.response_body.as_deref(),
            result.error_detail.as_deref(),
        )
    };
    let warning = if result.http_status == Some(429) {
        if is_spend_cap {
            Some(ProviderTierWarning::SpendCapReached)
        } else {
            Some(ProviderTierWarning::RateLimited)
        }
    } else {
        None
    };
    let from_flagship_model = is_standard_anthropic_model(&result.model_id);

    if let (Some(rpm_val), Some(itpm_val), Some(otpm_val)) = (rpm, itpm, otpm) {
        let tier = if rpm_val > ANTHROPIC_SCALE_RPM_THRESHOLD
            || itpm_val > ANTHROPIC_SCALE_ITPM_THRESHOLD
            || otpm_val > ANTHROPIC_SCALE_OTPM_THRESHOLD
        {
            ProviderTierKind::AnthropicCustom
        } else if rpm_val >= ANTHROPIC_SCALE_RPM_THRESHOLD
            || itpm_val >= ANTHROPIC_SCALE_ITPM_THRESHOLD
            || otpm_val >= ANTHROPIC_SCALE_OTPM_THRESHOLD
        {
            ProviderTierKind::AnthropicScale
        } else if rpm_val >= ANTHROPIC_BUILD_RPM_THRESHOLD
            || itpm_val >= ANTHROPIC_BUILD_ITPM_THRESHOLD
            || otpm_val >= ANTHROPIC_BUILD_OTPM_THRESHOLD
        {
            ProviderTierKind::AnthropicBuild
        } else if rpm_val >= ANTHROPIC_START_RPM_THRESHOLD
            || itpm_val >= ANTHROPIC_START_ITPM_THRESHOLD
            || otpm_val >= ANTHROPIC_START_OTPM_THRESHOLD
        {
            ProviderTierKind::AnthropicStart
        } else {
            ProviderTierKind::AnthropicEvaluation
        };

        return Some(ProviderTierInfo {
            provider: TierProvider::Anthropic,
            tier,
            rpm: Some(rpm_val),
            tpm,
            itpm: Some(itpm_val),
            otpm: Some(otpm_val),
            retry_after,
            model_id: result.model_id.clone(),
            http_status: result.http_status,
            error_code,
            warning,
            from_flagship_model,
        });
    }

    let fallback_tier = match result.http_status {
        Some(401) => Some(ProviderTierKind::AuthInvalid),
        Some(403) => Some(ProviderTierKind::Forbidden),
        Some(400) => {
            if combined_lower.contains("credit balance")
                || combined_lower.contains("balance is too low")
                || combined_lower.contains("billing")
            {
                Some(ProviderTierKind::QuotaExhausted)
            } else {
                Some(ProviderTierKind::BadRequestOrBalance)
            }
        }
        Some(429) => {
            if is_spend_cap {
                Some(ProviderTierKind::SpendLimitExceeded)
            } else {
                None
            }
        }
        _ => None,
    }?;

    Some(ProviderTierInfo {
        provider: TierProvider::Anthropic,
        tier: fallback_tier,
        rpm,
        tpm,
        itpm,
        otpm,
        retry_after,
        model_id: result.model_id.clone(),
        http_status: result.http_status,
        error_code,
        warning: None,
        from_flagship_model,
    })
}

/// Infer OpenAI Tier from a single [`ProbeModelResult`].
pub fn infer_openai_tier_from_result(
    result: &ProbeModelResult,
    base_url: Option<&str>,
    vendor_hint: Option<&str>,
    api_key: Option<&str>,
) -> Option<ProviderTierInfo> {
    if !matches!(
        result.protocol,
        ProtocolKind::OpenAiChat | ProtocolKind::OpenAiResponses
    ) {
        return None;
    }

    let is_openai = is_openai_context(
        base_url,
        vendor_hint,
        api_key,
        Some(&result.response_headers),
    );
    if !is_openai {
        return None;
    }

    let rpm = get_header_u64(&result.response_headers, "x-ratelimit-limit-requests");
    let tpm = get_header_u64(&result.response_headers, "x-ratelimit-limit-tokens");
    let error_code = extract_error_code(
        result.response_body.as_deref(),
        result.error_detail.as_deref(),
    );
    let warning = if result.http_status == Some(429) {
        classify_openai_429_warning(error_code.as_deref())
    } else {
        None
    };
    let from_flagship_model = is_flagship_openai_model(&result.model_id);

    if let (Some(rpm_val), Some(tpm_val)) = (rpm, tpm) {
        let tier = if tpm_val >= GROW_TPM_THRESHOLD || rpm_val >= GROW_RPM_THRESHOLD {
            ProviderTierKind::Grow
        } else if tpm_val >= LAUNCH_TPM_THRESHOLD || rpm_val >= LAUNCH_RPM_THRESHOLD {
            ProviderTierKind::Launch
        } else if tpm_val >= BUILD_TPM_THRESHOLD || rpm_val >= BUILD_RPM_THRESHOLD {
            ProviderTierKind::Build
        } else {
            ProviderTierKind::FreeOrCustom
        };

        return Some(ProviderTierInfo {
            provider: TierProvider::OpenAi,
            tier,
            rpm: Some(rpm_val),
            tpm: Some(tpm_val),
            itpm: None,
            otpm: None,
            retry_after: None,
            model_id: result.model_id.clone(),
            http_status: result.http_status,
            error_code,
            warning,
            from_flagship_model,
        });
    }

    let fallback_tier = match result.http_status {
        Some(401) => Some(ProviderTierKind::AuthInvalid),
        Some(403 | 404) => Some(ProviderTierKind::RestrictedOrFree),
        Some(429) => match warning {
            Some(ProviderTierWarning::QuotaExhausted) => Some(ProviderTierKind::QuotaExhausted),
            Some(ProviderTierWarning::SpendLimitExceeded) => {
                Some(ProviderTierKind::SpendLimitExceeded)
            }
            _ => None,
        },
        _ => None,
    }?;

    Some(ProviderTierInfo {
        provider: TierProvider::OpenAi,
        tier: fallback_tier,
        rpm,
        tpm,
        itpm: None,
        otpm: None,
        retry_after: None,
        model_id: result.model_id.clone(),
        http_status: result.http_status,
        error_code,
        warning: None,
        from_flagship_model,
    })
}

/// Infer provider Tier (Anthropic or OpenAI) from a single [`ProbeModelResult`].
pub fn infer_provider_tier_from_result(
    result: &ProbeModelResult,
    base_url: Option<&str>,
    vendor_hint: Option<&str>,
    api_key: Option<&str>,
) -> Option<ProviderTierInfo> {
    infer_anthropic_tier_from_result(result, base_url, vendor_hint, api_key)
        .or_else(|| infer_openai_tier_from_result(result, base_url, vendor_hint, api_key))
}

/// Aggregate the most authoritative provider Tier across multiple probe results.
pub fn infer_provider_tier_from_results(
    results: &[ProbeModelResult],
    base_url: Option<&str>,
    vendor_hint: Option<&str>,
    api_key: Option<&str>,
) -> Option<ProviderTierInfo> {
    let candidates: Vec<ProviderTierInfo> = results
        .iter()
        .filter_map(|r| infer_provider_tier_from_result(r, base_url, vendor_hint, api_key))
        .collect();

    if candidates.is_empty() {
        return None;
    }

    let rank_candidate = |info: &ProviderTierInfo| -> (u8, u8, u64, u64) {
        let basis_score = if info.tier.has_rate_limit_basis() {
            3
        } else if matches!(
            info.tier,
            ProviderTierKind::QuotaExhausted | ProviderTierKind::SpendLimitExceeded
        ) {
            2
        } else if matches!(
            info.tier,
            ProviderTierKind::RestrictedOrFree
                | ProviderTierKind::Forbidden
                | ProviderTierKind::BadRequestOrBalance
        ) {
            1
        } else {
            0
        };
        let model_score = model_rank(info.provider, &info.model_id);
        let token_limit = info.itpm.or(info.tpm).unwrap_or(0);
        (basis_score, model_score, token_limit, info.rpm.unwrap_or(0))
    };

    candidates
        .into_iter()
        .max_by_key(|info| rank_candidate(info))
}

pub fn format_u64_commas(n: u64) -> String {
    let s = n.to_string();
    let bytes = s.as_bytes();
    let mut out = String::with_capacity(s.len() + s.len() / 3);
    for (i, &b) in bytes.iter().enumerate() {
        if i > 0 && (bytes.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(b as char);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tester::ProbeModelStatus;

    fn mock_result(
        protocol: ProtocolKind,
        model_id: &str,
        http_status: u16,
        headers: &[(&str, &str)],
        body: Option<&str>,
    ) -> ProbeModelResult {
        ProbeModelResult {
            model_id: model_id.into(),
            protocol,
            status: if (200..300).contains(&http_status) {
                ProbeModelStatus::Passed
            } else {
                ProbeModelStatus::Failed
            },
            ttft_ms: Some(120),
            total_ms: 400,
            output_tokens: Some(1),
            input_tokens: Some(4),
            cache_read_tokens: None,
            cache_creation_tokens: None,
            tokens_per_sec: Some(10.0),
            reply_preview: Some("OK".into()),
            full_reply: Some("OK".into()),
            returned_model: Some(model_id.into()),
            model_mismatch: false,
            repetition_warning: false,
            http_status: Some(http_status),
            error_category: None,
            error_detail: None,
            suggested_protocol: None,
            retry_usage: None,
            active_probes: Vec::new(),
            response_headers: headers
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
            request_url: None,
            request_headers: BTreeMap::new(),
            request_body: None,
            response_body: body.map(str::to_string),
        }
    }

    #[test]
    fn infers_all_openai_tiers_from_rate_limit_headers() {
        let grow = mock_result(
            ProtocolKind::OpenAiChat,
            "gpt-6-astra",
            200,
            &[
                ("x-ratelimit-limit-requests", "15000"),
                ("x-ratelimit-limit-tokens", "40000000"),
            ],
            None,
        );
        let info =
            infer_provider_tier_from_result(&grow, Some("https://api.openai.com/v1"), None, None)
                .unwrap();
        assert_eq!(info.provider, TierProvider::OpenAi);
        assert_eq!(info.tier, ProviderTierKind::Grow);
        assert_eq!(info.rpm, Some(15_000));
        assert_eq!(info.tpm, Some(40_000_000));
        assert!(info.from_flagship_model);

        let launch = mock_result(
            ProtocolKind::OpenAiChat,
            "gpt-6-astra",
            200,
            &[
                ("x-ratelimit-limit-requests", "5000"),
                ("x-ratelimit-limit-tokens", "4000000"),
            ],
            None,
        );
        assert_eq!(
            infer_provider_tier_from_result(&launch, Some("https://api.openai.com/v1"), None, None)
                .unwrap()
                .tier,
            ProviderTierKind::Launch
        );

        let build = mock_result(
            ProtocolKind::OpenAiChat,
            "gpt-6-astra",
            200,
            &[
                ("x-ratelimit-limit-requests", "500"),
                ("x-ratelimit-limit-tokens", "1000000"),
            ],
            None,
        );
        assert_eq!(
            infer_provider_tier_from_result(&build, Some("https://api.openai.com/v1"), None, None)
                .unwrap()
                .tier,
            ProviderTierKind::Build
        );

        let free = mock_result(
            ProtocolKind::OpenAiChat,
            "gpt-6-astra",
            200,
            &[
                ("x-ratelimit-limit-requests", "200"),
                ("x-ratelimit-limit-tokens", "200000"),
            ],
            None,
        );
        assert_eq!(
            infer_provider_tier_from_result(&free, Some("https://api.openai.com/v1"), None, None)
                .unwrap()
                .tier,
            ProviderTierKind::FreeOrCustom
        );
    }

    #[test]
    fn infers_all_anthropic_tiers_from_rate_limit_headers() {
        let custom = mock_result(
            ProtocolKind::AnthropicMessages,
            "claude-opus-5-5",
            200,
            &[
                ("anthropic-organization-id", "org-1"),
                ("anthropic-ratelimit-requests-limit", "13000"),
                ("anthropic-ratelimit-input-tokens-limit", "10000000"),
                ("anthropic-ratelimit-output-tokens-limit", "2000000"),
            ],
            None,
        );
        let info =
            infer_provider_tier_from_result(&custom, Some("https://api.anthropic.com"), None, None)
                .unwrap();
        assert_eq!(info.provider, TierProvider::Anthropic);
        assert_eq!(info.tier, ProviderTierKind::AnthropicCustom);
        assert_eq!(info.rpm, Some(13_000));
        assert_eq!(info.itpm, Some(10_000_000));
        assert_eq!(info.otpm, Some(2_000_000));

        let scale = mock_result(
            ProtocolKind::AnthropicMessages,
            "claude-sonnet-4-6",
            200,
            &[
                ("anthropic-ratelimit-requests-limit", "10000"),
                ("anthropic-ratelimit-input-tokens-limit", "10000000"),
                ("anthropic-ratelimit-output-tokens-limit", "2000000"),
            ],
            None,
        );
        assert_eq!(
            infer_provider_tier_from_result(&scale, Some("https://api.anthropic.com"), None, None)
                .unwrap()
                .tier,
            ProviderTierKind::AnthropicScale
        );

        let build = mock_result(
            ProtocolKind::AnthropicMessages,
            "claude-sonnet-4-6",
            200,
            &[
                ("anthropic-ratelimit-requests-limit", "5000"),
                ("anthropic-ratelimit-input-tokens-limit", "5000000"),
                ("anthropic-ratelimit-output-tokens-limit", "1000000"),
            ],
            None,
        );
        assert_eq!(
            infer_provider_tier_from_result(&build, Some("https://api.anthropic.com"), None, None)
                .unwrap()
                .tier,
            ProviderTierKind::AnthropicBuild
        );

        let start = mock_result(
            ProtocolKind::AnthropicMessages,
            "claude-sonnet-4-6",
            200,
            &[
                ("anthropic-ratelimit-requests-limit", "1000"),
                ("anthropic-ratelimit-input-tokens-limit", "2000000"),
                ("anthropic-ratelimit-output-tokens-limit", "400000"),
            ],
            None,
        );
        assert_eq!(
            infer_provider_tier_from_result(&start, Some("https://api.anthropic.com"), None, None)
                .unwrap()
                .tier,
            ProviderTierKind::AnthropicStart
        );

        let evaluation = mock_result(
            ProtocolKind::AnthropicMessages,
            "claude-sonnet-4-6",
            200,
            &[
                ("anthropic-ratelimit-requests-limit", "50"),
                ("anthropic-ratelimit-input-tokens-limit", "30000"),
                ("anthropic-ratelimit-output-tokens-limit", "8000"),
            ],
            None,
        );
        assert_eq!(
            infer_provider_tier_from_result(
                &evaluation,
                Some("https://api.anthropic.com"),
                None,
                None
            )
            .unwrap()
            .tier,
            ProviderTierKind::AnthropicEvaluation
        );
    }

    #[test]
    fn handles_anthropic_error_statuses_and_429_spend_cap() {
        let low_balance = mock_result(
            ProtocolKind::AnthropicMessages,
            "claude-sonnet-4-6",
            400,
            &[],
            Some(
                r#"{"error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}"#,
            ),
        );
        assert_eq!(
            infer_provider_tier_from_result(
                &low_balance,
                Some("https://api.anthropic.com"),
                None,
                None
            )
            .unwrap()
            .tier,
            ProviderTierKind::QuotaExhausted
        );

        let spend_cap_with_headers = mock_result(
            ProtocolKind::AnthropicMessages,
            "claude-sonnet-4-6",
            429,
            &[
                ("anthropic-ratelimit-requests-limit", "5000"),
                ("anthropic-ratelimit-input-tokens-limit", "5000000"),
                ("anthropic-ratelimit-output-tokens-limit", "1000000"),
            ],
            Some(
                r#"{"error":{"type":"rate_limit_error","message":"enforced_spend_limit_reached"}}"#,
            ),
        );
        let sc = infer_provider_tier_from_result(
            &spend_cap_with_headers,
            Some("https://api.anthropic.com"),
            None,
            None,
        )
        .unwrap();
        assert_eq!(sc.tier, ProviderTierKind::AnthropicBuild);
        assert_eq!(sc.warning, Some(ProviderTierWarning::SpendCapReached));

        let rate_limited = mock_result(
            ProtocolKind::AnthropicMessages,
            "claude-sonnet-4-6",
            429,
            &[
                ("retry-after", "12"),
                ("anthropic-ratelimit-requests-limit", "1000"),
                ("anthropic-ratelimit-input-tokens-limit", "2000000"),
                ("anthropic-ratelimit-output-tokens-limit", "400000"),
            ],
            None,
        );
        let rl = infer_provider_tier_from_result(
            &rate_limited,
            Some("https://api.anthropic.com"),
            None,
            None,
        )
        .unwrap();
        assert_eq!(rl.tier, ProviderTierKind::AnthropicStart);
        assert_eq!(rl.warning, Some(ProviderTierWarning::RateLimited));
        assert_eq!(rl.retry_after.as_deref(), Some("12"));
    }

    #[test]
    fn handles_openai_error_statuses_and_skips_generic_relays() {
        let spend_with_headers = mock_result(
            ProtocolKind::OpenAiChat,
            "gpt-6-astra",
            429,
            &[
                ("x-ratelimit-limit-requests", "10000"),
                ("x-ratelimit-limit-tokens", "2000000"),
            ],
            Some(r#"{"error":{"code":"api_key_spend_limit_exceeded"}}"#),
        );
        let s = infer_provider_tier_from_result(
            &spend_with_headers,
            Some("https://api.openai.com/v1"),
            None,
            None,
        )
        .unwrap();
        assert_eq!(s.tier, ProviderTierKind::Launch);
        assert_eq!(s.warning, Some(ProviderTierWarning::SpendLimitExceeded));

        let relay = mock_result(
            ProtocolKind::OpenAiChat,
            "gpt-6-astra",
            200,
            &[
                ("x-ratelimit-limit-requests", "100"),
                ("x-ratelimit-limit-tokens", "100000"),
            ],
            None,
        );
        assert!(infer_provider_tier_from_result(
            &relay,
            Some("https://relay.example.com/v1"),
            Some("New API"),
            Some("sk-generic1234567890"),
        )
        .is_none());
    }

    #[test]
    fn aggregate_prefers_flagship_rate_limit_result() {
        let failed = mock_result(ProtocolKind::OpenAiChat, "dall-e-3", 404, &[], None);
        let mini = mock_result(
            ProtocolKind::OpenAiChat,
            "gpt-4o-mini",
            200,
            &[
                ("x-ratelimit-limit-requests", "500"),
                ("x-ratelimit-limit-tokens", "200000"),
            ],
            None,
        );
        let flagship = mock_result(
            ProtocolKind::OpenAiChat,
            "gpt-6-astra",
            200,
            &[
                ("x-ratelimit-limit-requests", "10000"),
                ("x-ratelimit-limit-tokens", "4000000"),
            ],
            None,
        );
        let best = infer_provider_tier_from_results(
            &[failed, mini, flagship],
            Some("https://api.openai.com/v1"),
            None,
            None,
        )
        .unwrap();
        assert_eq!(best.model_id, "gpt-6-astra");
        assert_eq!(best.tier, ProviderTierKind::Launch);
    }

    #[test]
    fn formats_numbers_with_commas() {
        assert_eq!(format_u64_commas(500), "500");
        assert_eq!(format_u64_commas(15_000), "15,000");
        assert_eq!(format_u64_commas(40_000_000), "40,000,000");
    }
}
