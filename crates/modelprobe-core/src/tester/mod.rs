//! Endpoint Lab core engine (Phase 1 + Phase 2).
//!
//! Wire types match `CONTRACT.md` §3.4 verbatim and remain 100% free of Tauri
//! dependencies so both `src-tauri` and `orp-cli` share identical behavior.

pub mod active_probes;
pub mod capabilities;
pub mod media;
pub mod models_catalog;
pub mod parser;
pub mod protocols;
pub mod provider_tier;
pub mod runner;

use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::str::FromStr;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

pub use active_probes::run_active_probes;
pub use capabilities::{
    infer_capabilities, is_image_gen_name, is_tts_name, should_skip_batch_by_default,
};
pub use media::{
    default_tts_voice, generate_image, generate_speech, GenerateImageRequest, GenerateImageResult,
    GenerateSpeechRequest, GenerateSpeechResult, TtsOutputFormat,
};
pub use models_catalog::{
    global_catalog, set_global_catalog, CatalogModel, CatalogProvider, CatalogSource,
    CompactCatalogSnapshot, ModelsCatalog, ModelsCatalogMeta, ModelsCatalogRecommendations,
    ModelsCatalogService,
};
pub use parser::{
    extract_host, is_loopback_or_lan_host, parse_endpoint_input, peek_clipboard_text,
};
pub use protocols::{
    build_catalog_http_client, build_tester_http_client, build_tester_http_client_with_proxy,
    chat_stream, detect_endpoint, discover_endpoint, probe_model, scrub_proxy_url,
    test_proxy_connectivity, validate_proxy_config, ChatStreamRequest, DetectEndpointRequest,
    ProbeModelRequest, ProxyTestOutcome,
};
pub use provider_tier::{
    format_u64_commas, infer_anthropic_tier_from_result, infer_openai_tier_from_result,
    infer_provider_tier_from_result, infer_provider_tier_from_results, is_anthropic_context,
    is_flagship_openai_model, is_openai_context, is_standard_anthropic_model, ProviderTierInfo,
    ProviderTierKind, ProviderTierWarning, TierProvider,
};
pub use runner::{
    run_probe_batch, run_probe_batch_with_protocols, BatchProbeOptions, NoopProbeProgressObserver,
    ProbeProgressObserver,
};

/// Wrapper for API keys in memory whose `Debug` and `Display` implementations
/// ALWAYS print `[REDACTED]`, preventing accidental credential leakage into
/// `tracing` logs or error messages (CONTRACT.md §3.4.4).
#[derive(Clone, PartialEq, Eq, Default)]
pub struct SecretString(String);

impl SecretString {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    pub fn expose(&self) -> &str {
        &self.0
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn masked(&self) -> String {
        mask_api_key(&self.0)
    }
}

impl From<String> for SecretString {
    fn from(value: String) -> Self {
        Self(value)
    }
}

impl From<&str> for SecretString {
    fn from(value: &str) -> Self {
        Self(value.to_string())
    }
}

impl fmt::Debug for SecretString {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[REDACTED]")
    }
}

impl fmt::Display for SecretString {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[REDACTED]")
    }
}

/// Mask an API key for display and storage in history/preset summaries.
///
/// Keys with `>= 12` characters keep the first 7 chars + `...` + last 4 chars
/// (e.g. `sk-z8kG...hmlc`). Shorter keys keep only a minimal prefix or are fully
/// masked with `*`.
pub fn mask_api_key(key: &str) -> String {
    let chars: Vec<char> = key.chars().collect();
    let n = chars.len();
    if n == 0 {
        return String::new();
    }
    if n >= 12 {
        let head: String = chars[..7].iter().collect();
        let tail: String = chars[n - 4..].iter().collect();
        format!("{head}...{tail}")
    } else if key.starts_with("sk-") && n > 3 {
        format!("sk-{}", "*".repeat(n - 3))
    } else if n > 4 {
        let head: String = chars[..2].iter().collect();
        format!("{head}{}", "*".repeat(n - 2))
    } else {
        "*".repeat(n)
    }
}

/// Supported upstream wire protocols (`CONTRACT.md` §3.4.1).
///
/// Explicit serde renames guarantee `'openaiChat'` / `'openaiResponses'`
/// (never `'openAiChat'`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ProtocolKind {
    #[serde(rename = "openaiChat")]
    OpenAiChat,
    #[serde(rename = "openaiResponses")]
    OpenAiResponses,
    #[serde(rename = "anthropicMessages")]
    AnthropicMessages,
    #[serde(rename = "geminiNative")]
    GeminiNative,
}

impl ProtocolKind {
    pub const ALL: [ProtocolKind; 4] = [
        ProtocolKind::OpenAiChat,
        ProtocolKind::OpenAiResponses,
        ProtocolKind::AnthropicMessages,
        ProtocolKind::GeminiNative,
    ];

    pub fn as_wire_str(self) -> &'static str {
        match self {
            ProtocolKind::OpenAiChat => "openaiChat",
            ProtocolKind::OpenAiResponses => "openaiResponses",
            ProtocolKind::AnthropicMessages => "anthropicMessages",
            ProtocolKind::GeminiNative => "geminiNative",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            ProtocolKind::OpenAiChat => "OpenAI Chat",
            ProtocolKind::OpenAiResponses => "OpenAI Responses",
            ProtocolKind::AnthropicMessages => "Anthropic Messages",
            ProtocolKind::GeminiNative => "Google Gemini",
        }
    }
}

impl fmt::Display for ProtocolKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_wire_str())
    }
}

impl FromStr for ProtocolKind {
    type Err = String;

    fn from_str(s: &str) -> std::result::Result<Self, Self::Err> {
        match s.trim() {
            "openaiChat" | "openai-chat" | "openai_chat" | "chat" => Ok(Self::OpenAiChat),
            "openaiResponses" | "openai-responses" | "openai_responses" | "responses" => {
                Ok(Self::OpenAiResponses)
            }
            "anthropicMessages" | "anthropic-messages" | "anthropic_messages" | "anthropic"
            | "claude" => Ok(Self::AnthropicMessages),
            "geminiNative" | "gemini-native" | "gemini_native" | "gemini" => Ok(Self::GeminiNative),
            other => Err(format!("unknown protocol kind: {other:?}")),
        }
    }
}

/// Explicit tagged union for endpoint authentication (`CONTRACT.md` §3.4.1 & §3.2.2).
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum EndpointAuth {
    Ephemeral { api_key: String },
    Preset { preset_id: String },
    HistoryRun { run_id: String },
    None,
}

impl fmt::Debug for EndpointAuth {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Ephemeral { .. } => f
                .debug_struct("Ephemeral")
                .field("api_key", &"[REDACTED]")
                .finish(),
            Self::Preset { preset_id } => f
                .debug_struct("Preset")
                .field("preset_id", preset_id)
                .finish(),
            Self::HistoryRun { run_id } => f
                .debug_struct("HistoryRun")
                .field("run_id", run_id)
                .finish(),
            Self::None => f.write_str("None"),
        }
    }
}

impl EndpointAuth {
    /// Resolve auth into an optional [`SecretString`] using preset and
    /// history-run lookup callbacks.
    pub fn resolve<FP, FH>(
        &self,
        preset_lookup: FP,
        history_run_lookup: FH,
    ) -> crate::Result<Option<SecretString>>
    where
        FP: FnOnce(&str) -> crate::Result<Option<SecretString>>,
        FH: FnOnce(&str) -> crate::Result<Option<SecretString>>,
    {
        match self {
            Self::Ephemeral { api_key } => {
                let trimmed = api_key.trim();
                if trimmed.is_empty() {
                    Ok(None)
                } else {
                    Ok(Some(SecretString::new(trimmed)))
                }
            }
            Self::Preset { preset_id } => preset_lookup(preset_id),
            Self::HistoryRun { run_id } => history_run_lookup(run_id),
            Self::None => Ok(None),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProxyMode {
    /// Respect OS / environment proxy settings (`HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`).
    #[default]
    System,
    /// Explicitly bypass all system and environment proxies.
    Direct,
    /// Route requests through a user-specified HTTP / HTTPS / SOCKS5 proxy URL.
    Custom,
}

fn default_proxy_bypass_local() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyConfig {
    #[serde(default)]
    pub mode: ProxyMode,
    #[serde(default)]
    pub url: String,
    /// When true (default), loopback and private LAN hosts bypass the custom proxy
    /// so local Ollama / LM Studio endpoints continue to work seamlessly.
    #[serde(default = "default_proxy_bypass_local")]
    pub bypass_local: bool,
}

impl Default for ProxyConfig {
    fn default() -> Self {
        Self {
            mode: ProxyMode::System,
            url: String::new(),
            bypass_local: true,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProbeProfile {
    #[default]
    Identity,
    Ping,
    Deep,
    Custom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CapabilitySource {
    Metadata,
    Inferred,
    Verified,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CapabilityKey {
    Vision,
    Tools,
    Reasoning,
    StructuredOutput,
    Files,
    WebSearch,
    Embedding,
    Rerank,
    ImageGen,
    Tts,
}

impl CapabilityKey {
    pub fn emoji(self) -> &'static str {
        match self {
            Self::Vision => "👁",
            Self::Tools => "🛠️",
            Self::Reasoning => "🧠",
            Self::StructuredOutput => "🔣",
            Self::Files => "📎",
            Self::WebSearch => "🌐",
            Self::Embedding => "📐",
            Self::Rerank => "🔀",
            Self::ImageGen => "🎨",
            Self::Tts => "🔊",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityBadge {
    pub capability: CapabilityKey,
    pub source: CapabilitySource,
    #[serde(default)]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProbeErrorCategory {
    AuthInvalid,
    WafBlocked,
    ClientRestricted,
    PermissionOrQuota,
    ModelNotFound,
    WrongPathOrProtocol,
    ParamOrProtocolMismatch,
    RateLimited,
    UpstreamError,
    NonJsonHtml,
    RedirectBlocked,
    NetworkOrTls,
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedEndpointInput {
    pub base_url: Option<String>,
    pub raw_url_mode: bool,
    pub api_keys: Vec<String>,
    pub vendor_hint: Option<String>,
    pub protocol_hint: Option<ProtocolKind>,
    pub candidate_models: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProtocolDetectionStatus {
    Verified,
    Partial,
    Unsupported,
    Untested,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtocolDetection {
    pub protocol: ProtocolKind,
    pub status: ProtocolDetectionStatus,
    pub endpoint_url: String,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredModel {
    pub id: String,
    pub owned_by: Option<String>,
    pub supported_protocols: Vec<ProtocolKind>,
    pub capabilities: Vec<CapabilityBadge>,
    pub skip_batch_by_default: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BalanceSnapshot {
    pub source: String,
    pub total_usd: Option<f64>,
    pub used_usd: Option<f64>,
    pub remaining_usd: Option<f64>,
    pub currency: String,
    pub raw_text: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedEndpoint {
    pub normalized_base_url: String,
    pub raw_url_mode: bool,
    pub vendor_hint: Option<String>,
    pub preferred_protocol: ProtocolKind,
    pub protocols: Vec<ProtocolDetection>,
    pub models: Vec<DiscoveredModel>,
    pub balance: Option<BalanceSnapshot>,
    pub warnings: Vec<String>,
}

impl DetectedEndpoint {
    /// In Auto, keep the endpoint default whenever the model accepts it.
    /// Only a model's own advertised alternatives can override the default.
    pub fn model_protocol_overrides(&self) -> HashMap<String, ProtocolKind> {
        self.models
            .iter()
            .filter(|m| !m.supported_protocols.contains(&self.preferred_protocol))
            .filter_map(|m| Some((m.id.clone(), *m.supported_protocols.first()?)))
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveProbeOutcome {
    pub capability: CapabilityKey,
    pub passed: bool,
    pub latency_ms: u64,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProbeModelStatus {
    Passed,
    Failed,
}

/// Earlier primary attempts only. Missing usage stays unknown, never inferred
/// from the final reply or from the separate active capability probes.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeRetryUsage {
    pub count: u32,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeModelResult {
    pub model_id: String,
    pub protocol: ProtocolKind,
    pub status: ProbeModelStatus,
    pub ttft_ms: Option<u64>,
    pub total_ms: u64,
    pub output_tokens: Option<u64>,
    pub input_tokens: Option<u64>,
    /// Prompt tokens the provider served from its prompt cache (Anthropic
    /// `cache_read_input_tokens`, OpenAI `*.cached_tokens`, Gemini
    /// `cachedContentTokenCount`). Already folded into `input_tokens`; kept
    /// separately so the history ledger can show the cache hit.
    #[serde(default)]
    pub cache_read_tokens: Option<u64>,
    /// Input tokens billed at the cache-write rate (Anthropic
    /// `cache_creation_input_tokens`); also folded into `input_tokens`.
    #[serde(default)]
    pub cache_creation_tokens: Option<u64>,
    pub tokens_per_sec: Option<f64>,
    pub reply_preview: Option<String>,
    pub full_reply: Option<String>,
    pub returned_model: Option<String>,
    pub model_mismatch: bool,
    pub repetition_warning: bool,
    pub http_status: Option<u16>,
    pub error_category: Option<ProbeErrorCategory>,
    pub error_detail: Option<String>,
    pub suggested_protocol: Option<ProtocolKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_usage: Option<ProbeRetryUsage>,
    pub active_probes: Vec<ActiveProbeOutcome>,
    pub response_headers: BTreeMap<String, String>,
    #[serde(default)]
    pub request_url: Option<String>,
    #[serde(default)]
    pub request_headers: BTreeMap<String, String>,
    #[serde(default)]
    pub request_body: Option<String>,
    #[serde(default)]
    pub response_body: Option<String>,
}

/// Never carries plaintext `api_key`, only `key_masked` (`CONTRACT.md` §3.1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointPresetSummary {
    pub id: String,
    pub label: String,
    pub base_url: String,
    pub raw_url_mode: bool,
    pub protocol_hint: Option<ProtocolKind>,
    pub vendor_hint: Option<String>,
    pub key_masked: Option<String>,
    pub has_key: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Historical probe run summary; never returns plaintext `api_key` over IPC.
///
/// Fields after `created_at` were added in migration v11 (detailed history),
/// and `has_key` was added in migration v14 so history runs can be re-tested
/// without re-pasting the API key while keeping plaintext isolated in Rust.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeRunSummary {
    pub id: String,
    pub preset_id: Option<String>,
    pub host: String,
    pub base_url: String,
    pub protocol: ProtocolKind,
    pub vendor_hint: Option<String>,
    pub key_masked: Option<String>,
    /// Whether this run has a stored API key in Rust SQLite that can be reused
    /// via `EndpointAuth::HistoryRun` (never exposed as plaintext over IPC).
    #[serde(default)]
    pub has_key: bool,
    pub models_total: usize,
    pub models_passed: usize,
    pub models_failed: usize,
    pub summary_json: String,
    /// When the run finished and was recorded.
    pub created_at: DateTime<Utc>,
    #[serde(default)]
    pub profile: Option<ProbeProfile>,
    #[serde(default)]
    pub custom_prompt: Option<String>,
    #[serde(default)]
    pub language: Option<String>,
    #[serde(default)]
    pub concurrency: Option<usize>,
    #[serde(default)]
    pub active_capabilities: Vec<CapabilityKey>,
    #[serde(default)]
    pub raw_url_mode: bool,
    #[serde(default)]
    pub started_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub duration_ms: Option<u64>,
    /// The user stopped the run before every model finished.
    #[serde(default)]
    pub cancelled: bool,
    /// Models whose upstream answered as a *different* model.
    #[serde(default)]
    pub models_mismatch: usize,
    /// The `User-Agent` this run presented (wire-client identity override);
    /// `None` = the transparent `ModelProbe/<version>` default. Recorded so
    /// history re-tests reproduce the run faithfully.
    #[serde(default)]
    pub client_identity: Option<String>,
    /// Pinned runs are exempt from automatic retention pruning.
    #[serde(default)]
    pub pinned: bool,
    /// Full per-model results are stored (every run since v11).
    #[serde(default)]
    pub has_details: bool,
}

/// One recorded run with every per-model result exactly as the probe
/// returned it (reply text, returned model, active probes, headers…).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeRunDetail {
    pub run: ProbeRunSummary,
    pub results: Vec<ProbeModelResult>,
    /// Balance seen by the Lab when the run started, if any.
    pub balance: Option<BalanceSnapshot>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProbeHistoryOutcome {
    #[default]
    All,
    AllPassed,
    HasFailed,
    HasMismatch,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeHistoryQuery {
    /// Matches host, base URL, vendor, masked key or any tested model ID.
    #[serde(default)]
    pub search: Option<String>,
    /// Exact tested model ID filter (`probe_run_models.model_id`).
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub outcome: ProbeHistoryOutcome,
    #[serde(default)]
    pub protocol: Option<ProtocolKind>,
    /// Only runs where at least one model failed with this category; the
    /// model ledger narrows to those model results.
    #[serde(default)]
    pub error_category: Option<ProbeErrorCategory>,
    /// Only runs recorded at or after this instant.
    #[serde(default)]
    pub since: Option<DateTime<Utc>>,
    #[serde(default)]
    pub pinned_only: bool,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub offset: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeHistoryStats {
    pub runs: usize,
    pub models_total: usize,
    pub models_passed: usize,
    pub models_failed: usize,
    pub models_mismatch: usize,
}

/// One page of runs plus totals for the whole filtered set.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeHistoryPage {
    pub items: Vec<ProbeRunSummary>,
    pub total: usize,
    pub stats: ProbeHistoryStats,
    /// Distinct model IDs recorded across history (ordered by frequency desc).
    #[serde(default)]
    pub available_models: Vec<String>,
    /// Error categories seen across history, with how many runs hit each
    /// (most frequent first). Feeds the error-type filter.
    #[serde(default)]
    pub available_error_categories: Vec<ErrorCategoryCount>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorCategoryCount {
    pub category: ProbeErrorCategory,
    pub runs: usize,
}

/// One per-model verification record across runs — the ledger behind the
/// history "model view". `result` is slimmed: request/response bodies,
/// headers and the exchange are dropped (the run detail still carries them),
/// while the preview, telemetry and cache counters stay for the table.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelProbeRecord {
    pub run_id: String,
    /// Stable row key within a run, including repeated probes of the same ID.
    pub position: usize,
    pub host: String,
    pub base_url: String,
    pub vendor_hint: Option<String>,
    pub protocol: ProtocolKind,
    /// When the owning run was recorded.
    pub created_at: DateTime<Utc>,
    pub result: ProbeModelResult,
}

/// A page of model records plus the total for the whole filtered set.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelRecordPage {
    pub records: Vec<ModelProbeRecord>,
    pub total: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChatRole {
    System,
    User,
    Assistant,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub role: ChatRole,
    pub content: String,
}

/// Optional reasoning/thinking effort level for live streaming chat.
///
/// Sent verbatim as `reasoning_effort` (OpenAI Chat) / `reasoning.effort`
/// (OpenAI Responses), and mapped to token budgets / thinking levels for
/// Anthropic Messages and Gemini Native.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReasoningEffort {
    Off,
    None,
    Minimal,
    Low,
    Medium,
    High,
    Xhigh,
}

impl ReasoningEffort {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::None => "none",
            Self::Minimal => "minimal",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Xhigh => "xhigh",
        }
    }

    pub const fn is_disabled(self) -> bool {
        matches!(self, Self::Off | Self::None)
    }

    pub const fn budget_tokens(self) -> Option<u32> {
        match self {
            Self::Off | Self::None => None,
            Self::Minimal => Some(1024),
            Self::Low => Some(2048),
            Self::Medium => Some(4096),
            Self::High => Some(8192),
            Self::Xhigh => Some(16384),
        }
    }

    pub const fn gemini_thinking_level(self) -> Option<&'static str> {
        match self {
            Self::Off | Self::None => None,
            Self::Minimal => Some("MINIMAL"),
            Self::Low => Some("LOW"),
            Self::Medium => Some("MEDIUM"),
            Self::High | Self::Xhigh => Some("HIGH"),
        }
    }
}

/// Incremental chat event streamed over Tauri v2 `Channel<ChatStreamEvent>`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ChatStreamEvent {
    Delta {
        text: String,
        reasoning: Option<String>,
        ttft_ms: Option<u64>,
    },
    Done {
        total_ms: u64,
        input_tokens: Option<u64>,
        output_tokens: Option<u64>,
        cache_read_tokens: Option<u64>,
        cache_creation_tokens: Option<u64>,
        tokens_per_sec: Option<f64>,
        returned_model: Option<String>,
    },
    Error {
        error_category: ProbeErrorCategory,
        message: String,
        http_status: Option<u16>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TesterClipboardPeek {
    pub detected: bool,
    pub host: Option<String>,
    pub key_count: usize,
    pub vendor_hint: Option<String>,
    pub protocol_hint: Option<ProtocolKind>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TesterProbeModelsResult {
    pub run_id: String,
    pub results: Vec<ProbeModelResult>,
    pub history_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TesterProbePhase {
    Running,
    Done,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TesterProbeProgress {
    pub run_id: String,
    pub model_id: String,
    pub phase: TesterProbePhase,
    pub completed: usize,
    pub total: usize,
    pub result: Option<ProbeModelResult>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secret_string_redacts_debug_and_display() {
        let s = SecretString::new("sk-supersecret1234567890");
        assert_eq!(format!("{s:?}"), "[REDACTED]");
        assert_eq!(format!("{s}"), "[REDACTED]");
        assert_eq!(s.expose(), "sk-supersecret1234567890");
    }

    #[test]
    fn mask_api_key_handles_long_and_short_keys() {
        assert_eq!(
            mask_api_key("sk-z8kGcmFwTESTfixtureKEY0000000000000000000000hmlc"),
            "sk-z8kG...hmlc"
        );
        assert_eq!(mask_api_key("sk-12345"), "sk-*****");
        assert_eq!(mask_api_key("abc"), "***");
        assert_eq!(mask_api_key(""), "");
    }

    #[test]
    fn serde_wire_format_matches_contract_exact_names() {
        assert_eq!(
            serde_json::to_string(&ProtocolKind::OpenAiChat).unwrap(),
            "\"openaiChat\""
        );
        assert_eq!(
            serde_json::to_string(&ProtocolKind::OpenAiResponses).unwrap(),
            "\"openaiResponses\""
        );
        assert_eq!(
            serde_json::to_string(&ProtocolKind::AnthropicMessages).unwrap(),
            "\"anthropicMessages\""
        );
        assert_eq!(
            serde_json::to_string(&ProtocolKind::GeminiNative).unwrap(),
            "\"geminiNative\""
        );

        let auth = EndpointAuth::Ephemeral {
            api_key: "sk-secret1234567890".into(),
        };
        assert!(!format!("{auth:?}").contains("sk-secret"));
        let v: serde_json::Value = serde_json::to_value(&auth).unwrap();
        assert_eq!(v["kind"], "ephemeral");
        assert_eq!(v["apiKey"], "sk-secret1234567890");
        assert!(v.get("api_key").is_none());

        let preset_auth = EndpointAuth::Preset {
            preset_id: "p-1".into(),
        };
        let pv: serde_json::Value = serde_json::to_value(&preset_auth).unwrap();
        assert_eq!(pv["kind"], "preset");
        assert_eq!(pv["presetId"], "p-1");

        let ev = ChatStreamEvent::Delta {
            text: "hi".into(),
            reasoning: Some("hmm".into()),
            ttft_ms: Some(42),
        };
        let evv: serde_json::Value = serde_json::to_value(&ev).unwrap();
        assert_eq!(evv["kind"], "delta");
        assert_eq!(evv["ttftMs"], 42);
        assert!(evv.get("ttft_ms").is_none());

        let err_ev = ChatStreamEvent::Error {
            error_category: ProbeErrorCategory::WafBlocked,
            message: "blocked".into(),
            http_status: Some(403),
        };
        let err_v: serde_json::Value = serde_json::to_value(&err_ev).unwrap();
        assert_eq!(err_v["kind"], "error");
        assert_eq!(err_v["errorCategory"], "wafBlocked");
        assert_eq!(err_v["httpStatus"], 403);
    }
}
