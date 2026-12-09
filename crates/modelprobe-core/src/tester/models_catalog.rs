//! Dynamic AI model catalog powered by `models.dev` (`https://models.dev/api.json`).
//!
//! Architecture (three-tier SWR fallback):
//! 1. In-memory indexed [`ModelsCatalog`] behind `ArcSwap` (zero-lock reads).
//! 2. Local disk cache (`<data_dir>/models_dev_cache.json`) with HTTP `ETag`
//!    (`If-None-Match`) conditional refresh every 24 hours.
//! 3. Embedded compact snapshot (`models_catalog_fallback.json`) compiled into
//!    the binary so first-launch and offline environments still get fresh,
//!    accurate model recommendations and capability metadata.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use arc_swap::ArcSwap;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::parser::extract_host;
use super::ProtocolKind;

pub const MODELS_DEV_API_URL: &str = "https://models.dev/api.json";
pub const CATALOG_CACHE_FILENAME: &str = "models_dev_cache.json";
pub const CATALOG_SCHEMA_VERSION: u32 = 2;
const LEGACY_CATALOG_SCHEMA_VERSION: u32 = 1;
pub const CATALOG_TTL_SECS: i64 = 24 * 60 * 60;
/// Maximum models retained per uncurated third-party aggregator gateway
/// (plus any model whose canonical ID does not exist in primary providers).
const MAX_UNCURATED_GATEWAY_MODELS: usize = 6;

const EMBEDDED_FALLBACK_JSON: &str = include_str!("models_catalog_fallback.json");

const FIRST_PARTY_PROVIDERS: &[&str] = &[
    "openai",
    "anthropic",
    "google",
    "deepseek",
    "xai",
    "alibaba-cn",
    "alibaba",
    "moonshotai-cn",
    "moonshotai",
    "zhipuai",
    "zai",
    "minimax",
    "minimax-cn",
    "mistral",
    "cohere",
    "stepfun",
];

/// Primary first-party labs and major developer platforms whose full model
/// catalogs are retained without aggregator cap.
const CURATED_FULL_PROVIDERS: &[&str] = &[
    "openai",
    "anthropic",
    "google",
    "deepseek",
    "xai",
    "openrouter",
    "groq",
    "nvidia",
    "siliconflow",
    "alibaba",
    "alibaba-cn",
    "mistral",
    "huggingface",
    "moonshotai",
    "moonshotai-cn",
    "zhipuai",
    "zai",
    "minimax",
    "minimax-cn",
    "togetherai",
    "fireworks-ai",
    "perplexity",
    "cohere",
    "stepfun",
    "cerebras",
    "deepinfra",
    "github-models",
    "azure",
    "google-vertex",
    "cloudflare-workers-ai",
    "302ai",
    "aihubmix",
    "poe",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CatalogSource {
    Bundled,
    Cache,
    Remote,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogModel {
    pub id: String,
    pub name: String,
    pub provider_id: String,
    pub provider_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub family: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub release_date: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub knowledge: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default)]
    pub reasoning: bool,
    #[serde(default)]
    pub tool_call: bool,
    #[serde(default)]
    pub structured_output: bool,
    #[serde(default)]
    pub attachment: bool,
    #[serde(default)]
    pub vision: bool,
    #[serde(default)]
    pub pdf: bool,
    #[serde(default = "default_true")]
    pub text_output: bool,
    #[serde(default)]
    pub non_text_output: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_limit: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_limit: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_cost_per_m: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_cost_per_m: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_read_cost_per_m: Option<f64>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogProvider {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub npm: Option<String>,
    #[serde(default)]
    pub models: Vec<CatalogModel>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactCatalogSnapshot {
    pub version: u32,
    pub source: CatalogSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub etag: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fetched_at: Option<String>,
    pub providers: BTreeMap<String, CatalogProvider>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelsCatalogMeta {
    pub source: CatalogSource,
    pub fetched_at: Option<String>,
    pub etag: Option<String>,
    pub provider_count: usize,
    pub model_count: usize,
    pub stale: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelsCatalogRecommendations {
    pub matched_provider_id: Option<String>,
    pub matched_provider_name: Option<String>,
    pub models: Vec<CatalogModel>,
    pub meta: ModelsCatalogMeta,
}

#[derive(Debug, Clone)]
struct ProviderEntry {
    id: String,
    name: String,
    api: Option<String>,
    npm: Option<String>,
    indices: Vec<usize>,
}

/// Immutable indexed snapshot of the `models.dev` catalog.
///
/// Stores each [`CatalogModel`] once in `all_models` (no duplicate provider
/// tree in memory) and resolves provider-scoped lookups via `providers` slices.
#[derive(Debug)]
pub struct ModelsCatalog {
    version: u32,
    source: CatalogSource,
    etag: Option<String>,
    fetched_at: Option<String>,
    providers: HashMap<String, ProviderEntry>,
    all_models: Vec<CatalogModel>,
    by_model_id: HashMap<String, usize>,
    by_bare_id: HashMap<String, usize>,
    host_to_provider: HashMap<String, String>,
}

impl ModelsCatalog {
    /// Load the bundled fallback snapshot embedded at compile time.
    pub fn from_embedded() -> Self {
        let snapshot: CompactCatalogSnapshot = serde_json::from_str(EMBEDDED_FALLBACK_JSON)
            .expect("embedded models_catalog_fallback.json must be valid");
        Self::from_snapshot(snapshot)
    }

    /// Build an indexed, deduplicated catalog from a compact snapshot,
    /// consuming the snapshot so models are never cloned twice in memory.
    pub fn from_snapshot(mut snapshot: CompactCatalogSnapshot) -> Self {
        compact_snapshot_in_place(&mut snapshot);

        let total_models: usize = snapshot.providers.values().map(|p| p.models.len()).sum();
        let provider_count = snapshot.providers.len();

        let mut all_models = Vec::with_capacity(total_models);
        let mut providers: HashMap<String, ProviderEntry> = HashMap::with_capacity(provider_count);
        let mut by_model_id: HashMap<String, usize> = HashMap::with_capacity(total_models / 2 + 16);
        let mut by_bare_id: HashMap<String, usize> = HashMap::with_capacity(total_models / 2 + 16);
        let mut host_to_provider: HashMap<String, String> = HashMap::new();

        for (pid, mut provider) in snapshot.providers {
            provider.models.sort_by(compare_models_freshness);
            let pid_lower = pid.to_ascii_lowercase();

            if let Some(api) = provider.api.as_deref() {
                if let Some(host) = extract_host(api) {
                    let host_key = host.to_ascii_lowercase();
                    match host_to_provider.get(&host_key) {
                        Some(existing)
                            if provider_priority(existing) <= provider_priority(&pid_lower) => {}
                        _ => {
                            host_to_provider.insert(host_key, pid_lower.clone());
                        }
                    }
                }
            }

            let mut indices = Vec::with_capacity(provider.models.len());
            for model in provider.models {
                let idx = all_models.len();
                let lower_id = model.id.to_ascii_lowercase();
                let bare = canonical_lookup_key(&lower_id);
                all_models.push(model);
                indices.push(idx);

                update_best_lookup(&mut by_model_id, lower_id, idx, &all_models);
                if !bare.is_empty() {
                    update_best_lookup(&mut by_bare_id, bare, idx, &all_models);
                }
            }

            providers.insert(
                pid_lower,
                ProviderEntry {
                    id: provider.id,
                    name: provider.name,
                    api: provider.api,
                    npm: provider.npm,
                    indices,
                },
            );
        }

        all_models.shrink_to_fit();
        providers.shrink_to_fit();
        by_model_id.shrink_to_fit();
        by_bare_id.shrink_to_fit();
        host_to_provider.shrink_to_fit();

        Self {
            version: CATALOG_SCHEMA_VERSION,
            source: snapshot.source,
            etag: snapshot.etag,
            fetched_at: snapshot.fetched_at,
            providers,
            all_models,
            by_model_id,
            by_bare_id,
            host_to_provider,
        }
    }

    /// Parse raw `https://models.dev/api.json` payload into a compact indexed catalog.
    pub fn from_models_dev_api_json(
        raw: &str,
        etag: Option<String>,
        fetched_at: Option<String>,
    ) -> anyhow::Result<Self> {
        let root: BTreeMap<String, Value> = serde_json::from_str(raw)?;
        let mut providers = BTreeMap::new();

        for (pid, pval) in root {
            let Some(pobj) = pval.as_object() else {
                continue;
            };
            let Some(models_obj) = pobj.get("models").and_then(Value::as_object) else {
                continue;
            };
            if models_obj.is_empty() {
                continue;
            }
            let pname = pobj
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or(&pid)
                .to_string();
            let api = pobj.get("api").and_then(Value::as_str).map(str::to_string);
            let npm = pobj.get("npm").and_then(Value::as_str).map(str::to_string);

            let mut models = Vec::with_capacity(models_obj.len());
            for (mid, mval) in models_obj {
                let Some(mobj) = mval.as_object() else {
                    continue;
                };
                let id = mobj
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or(mid)
                    .to_string();
                let name = mobj
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or(&id)
                    .to_string();

                let modalities = mobj.get("modalities").and_then(Value::as_object);
                let in_mods: Vec<String> = modalities
                    .and_then(|m| m.get("input"))
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(|s| s.to_ascii_lowercase())
                            .collect()
                    })
                    .unwrap_or_default();
                let out_mods: Vec<String> = modalities
                    .and_then(|m| m.get("output"))
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(|s| s.to_ascii_lowercase())
                            .collect()
                    })
                    .unwrap_or_default();

                let text_output = out_mods.is_empty() || out_mods.iter().any(|s| s == "text");
                let non_text_output = out_mods
                    .iter()
                    .any(|s| matches!(s.as_str(), "image" | "video" | "audio"));

                let limit = mobj.get("limit").and_then(Value::as_object);
                let cost = mobj.get("cost").and_then(Value::as_object);

                models.push(CatalogModel {
                    id,
                    name,
                    provider_id: pid.clone(),
                    provider_name: pname.clone(),
                    family: mobj
                        .get("family")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    release_date: mobj
                        .get("release_date")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    knowledge: mobj
                        .get("knowledge")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    status: mobj
                        .get("status")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    reasoning: mobj
                        .get("reasoning")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                    tool_call: mobj
                        .get("tool_call")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                    structured_output: mobj
                        .get("structured_output")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                    attachment: mobj
                        .get("attachment")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                    vision: in_mods.iter().any(|s| s == "image"),
                    pdf: in_mods.iter().any(|s| s == "pdf"),
                    text_output,
                    non_text_output,
                    context_limit: limit.and_then(|l| l.get("context")).and_then(Value::as_u64),
                    output_limit: limit.and_then(|l| l.get("output")).and_then(Value::as_u64),
                    input_cost_per_m: cost.and_then(|c| c.get("input")).and_then(Value::as_f64),
                    output_cost_per_m: cost.and_then(|c| c.get("output")).and_then(Value::as_f64),
                    cache_read_cost_per_m: cost
                        .and_then(|c| c.get("cache_read"))
                        .and_then(Value::as_f64),
                });
            }

            if !models.is_empty() {
                providers.insert(
                    pid.clone(),
                    CatalogProvider {
                        id: pid,
                        name: pname,
                        api,
                        npm,
                        models,
                    },
                );
            }
        }

        if providers.is_empty() {
            anyhow::bail!("models.dev api.json contained no usable providers");
        }

        let snapshot = CompactCatalogSnapshot {
            version: CATALOG_SCHEMA_VERSION,
            source: CatalogSource::Remote,
            etag,
            fetched_at,
            providers,
        };
        Ok(Self::from_snapshot(snapshot))
    }

    /// Materialize a serializable [`CompactCatalogSnapshot`] on demand for disk cache persistence.
    pub fn to_snapshot(&self) -> CompactCatalogSnapshot {
        let mut providers = BTreeMap::new();
        for entry in self.providers.values() {
            let models: Vec<CatalogModel> = entry
                .indices
                .iter()
                .filter_map(|&idx| self.all_models.get(idx).cloned())
                .collect();
            providers.insert(
                entry.id.clone(),
                CatalogProvider {
                    id: entry.id.clone(),
                    name: entry.name.clone(),
                    api: entry.api.clone(),
                    npm: entry.npm.clone(),
                    models,
                },
            );
        }
        CompactCatalogSnapshot {
            version: self.version,
            source: self.source,
            etag: self.etag.clone(),
            fetched_at: self.fetched_at.clone(),
            providers,
        }
    }

    pub fn etag(&self) -> Option<&str> {
        self.etag.as_deref()
    }

    pub fn meta(&self) -> ModelsCatalogMeta {
        ModelsCatalogMeta {
            source: self.source,
            fetched_at: self.fetched_at.clone(),
            etag: self.etag.clone(),
            provider_count: self.providers.len(),
            model_count: self.all_models.len(),
            stale: self.is_stale(),
        }
    }

    pub fn is_stale(&self) -> bool {
        if self.source == CatalogSource::Bundled {
            return true;
        }
        let Some(fetched) = self.fetched_at.as_deref() else {
            return true;
        };
        let Ok(dt) = DateTime::parse_from_rfc3339(fetched) else {
            return true;
        };
        let age = Utc::now().signed_duration_since(dt.with_timezone(&Utc));
        age.num_seconds() >= CATALOG_TTL_SECS
    }

    /// Resolve a `models.dev` provider ID from endpoint `base_url` and/or `vendor_hint`.
    pub fn resolve_provider_id(
        &self,
        base_url: Option<&str>,
        vendor_hint: Option<&str>,
    ) -> Option<String> {
        if let Some(url) = base_url.map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(host) = extract_host(url) {
                let host_lower = host.to_ascii_lowercase();
                if let Some(known) = map_known_host_to_provider(&host_lower) {
                    if self.providers.contains_key(known) {
                        return Some(known.to_string());
                    }
                }
                if let Some(pid) = self.host_to_provider.get(&host_lower) {
                    return Some(pid.clone());
                }
            }
        }

        if let Some(hint) = vendor_hint.map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(mapped) = map_vendor_hint_to_provider(&hint.to_ascii_lowercase()) {
                if self.providers.contains_key(mapped) {
                    return Some(mapped.to_string());
                }
            }
        }

        None
    }

    fn lookup_in_provider(&self, pid_lower: &str, model_lower: &str) -> Option<&CatalogModel> {
        let entry = self.providers.get(pid_lower)?;
        for &idx in &entry.indices {
            if let Some(m) = self.all_models.get(idx) {
                if m.id.eq_ignore_ascii_case(model_lower) {
                    return Some(m);
                }
            }
        }
        None
    }

    /// Look up a single model's catalog specifications by ID (exact, provider-scoped,
    /// or normalized bare ID without org prefix / date suffix).
    pub fn lookup(
        &self,
        model_id: &str,
        base_url: Option<&str>,
        vendor_hint: Option<&str>,
    ) -> Option<&CatalogModel> {
        let trimmed = model_id.trim();
        if trimmed.is_empty() {
            return None;
        }
        let lower = trimmed.to_ascii_lowercase();

        if let Some(pid) = self.resolve_provider_id(base_url, vendor_hint) {
            if let Some(found) = self.lookup_in_provider(&pid, &lower) {
                return Some(found);
            }
            // Some endpoints prefix models with `models/` (Gemini) or `<org>/`
            let stripped = strip_model_namespace(&lower);
            if stripped != lower {
                if let Some(found) = self.lookup_in_provider(&pid, stripped) {
                    return Some(found);
                }
            }
        }

        if let Some(&idx) = self.by_model_id.get(&lower) {
            return self.all_models.get(idx);
        }

        let stripped = strip_model_namespace(&lower);
        if stripped != lower {
            if let Some(&idx) = self.by_model_id.get(stripped) {
                return self.all_models.get(idx);
            }
        }

        let bare = canonical_lookup_key(&lower);
        if let Some(&idx) = self.by_bare_id.get(&bare) {
            return self.all_models.get(idx);
        }

        None
    }

    /// Recommend latest mainstream chat models tailored to the detected provider,
    /// falling back to protocol-aware cross-lab flagships for unknown relays.
    pub fn recommend(
        &self,
        base_url: Option<&str>,
        vendor_hint: Option<&str>,
        protocol: ProtocolKind,
        limit: usize,
    ) -> ModelsCatalogRecommendations {
        let limit = limit.clamp(1, 12);
        let matched_pid = self.resolve_provider_id(base_url, vendor_hint);

        let (models, matched_provider_id, matched_provider_name) = if let Some(pid) = matched_pid {
            let picked = self.pick_latest_for_provider(&pid, limit, None);
            let pname = self
                .providers
                .get(&pid)
                .map(|p| p.name.clone())
                .unwrap_or_else(|| pid.clone());
            if picked.is_empty() {
                (self.pick_for_protocol(protocol, limit), None, None)
            } else {
                (picked, Some(pid), Some(pname))
            }
        } else {
            (self.pick_for_protocol(protocol, limit), None, None)
        };

        ModelsCatalogRecommendations {
            matched_provider_id,
            matched_provider_name,
            models,
            meta: self.meta(),
        }
    }

    /// Fuzzy/substring search across the catalog for manual model ID autocomplete.
    pub fn search(
        &self,
        query: &str,
        base_url: Option<&str>,
        vendor_hint: Option<&str>,
        protocol: Option<ProtocolKind>,
        limit: usize,
    ) -> Vec<CatalogModel> {
        let limit = limit.clamp(1, 30);
        let trimmed = query.trim().to_ascii_lowercase();
        let matched_pid = self.resolve_provider_id(base_url, vendor_hint);

        if trimmed.is_empty() {
            return self
                .recommend(
                    base_url,
                    vendor_hint,
                    protocol.unwrap_or(ProtocolKind::OpenAiChat),
                    limit.min(8),
                )
                .models;
        }

        let tokens: Vec<&str> = trimmed.split_whitespace().collect();
        let proto_providers: &[&str] = match protocol {
            Some(ProtocolKind::AnthropicMessages) => &["anthropic"],
            Some(ProtocolKind::GeminiNative) => &["google"],
            Some(ProtocolKind::OpenAiResponses) => &["openai"],
            Some(ProtocolKind::OpenAiChat) | None => &[],
        };

        let mut scored: Vec<(i32, &str, usize)> = Vec::new();
        for (idx, m) in self.all_models.iter().enumerate() {
            if !tokens.iter().all(|tok| {
                contains_ignore_ascii_case(&m.id, tok)
                    || contains_ignore_ascii_case(&m.name, tok)
                    || contains_ignore_ascii_case(&m.provider_name, tok)
            }) {
                continue;
            }

            let mut score: i32 = 0;
            if m.id.eq_ignore_ascii_case(&trimmed) {
                score += 1200;
            } else if starts_with_ignore_ascii_case(&m.id, &trimmed) {
                score += 700;
            } else if starts_with_ignore_ascii_case(strip_model_namespace(&m.id), &trimmed) {
                score += 620;
            } else if contains_ignore_ascii_case(&m.id, &trimmed) {
                score += 400;
            } else if starts_with_ignore_ascii_case(&m.name, &trimmed) {
                score += 320;
            } else if contains_ignore_ascii_case(&m.name, &trimmed) {
                score += 220;
            } else {
                score += 120;
            }

            if let Some(ref pid) = matched_pid {
                if m.provider_id.eq_ignore_ascii_case(pid) {
                    score += 350;
                }
            } else if proto_providers
                .iter()
                .any(|p| m.provider_id.eq_ignore_ascii_case(p))
            {
                score += 220;
            }

            if is_first_party_provider(&m.provider_id) {
                score += 120;
            }

            if m.status.as_deref() == Some("deprecated") {
                score -= 220;
            } else if m.status.as_deref() == Some("alpha") {
                score -= 80;
            }

            if m.text_output && !m.non_text_output {
                score += 60;
            }
            if is_noisy_variant_id_case_insensitive(&m.id) {
                score -= 90;
            }

            let rel = m.release_date.as_deref().unwrap_or("");
            scored.push((score, rel, idx));
        }

        scored.sort_by(|a, b| {
            b.0.cmp(&a.0).then_with(|| b.1.cmp(a.1)).then_with(|| {
                self.all_models[a.2]
                    .id
                    .len()
                    .cmp(&self.all_models[b.2].id.len())
            })
        });

        let mut seen_ids = HashSet::new();
        let mut out = Vec::with_capacity(limit);
        for (_, _, idx) in scored {
            let m = &self.all_models[idx];
            if seen_ids.insert(m.id.to_ascii_lowercase()) {
                out.push(m.clone());
                if out.len() >= limit {
                    break;
                }
            }
        }
        out
    }

    fn pick_for_protocol(&self, protocol: ProtocolKind, limit: usize) -> Vec<CatalogModel> {
        match protocol {
            ProtocolKind::AnthropicMessages => {
                self.pick_latest_for_provider("anthropic", limit, None)
            }
            ProtocolKind::GeminiNative => self.pick_latest_for_provider("google", limit, None),
            ProtocolKind::OpenAiResponses => {
                // Prioritize frontier reasoning/coding models from OpenAI.
                let picked = self.pick_latest_for_provider(
                    "openai",
                    limit,
                    Some(|m: &CatalogModel| m.reasoning),
                );
                if picked.len() >= limit {
                    picked
                } else {
                    self.pick_latest_for_provider("openai", limit, None)
                }
            }
            ProtocolKind::OpenAiChat => {
                // Cross-lab flagship mix for generic OpenAI-compatible relays.
                let plan: &[(&str, usize)] = &[
                    ("openai", 2),
                    ("anthropic", 1),
                    ("google", 1),
                    ("deepseek", 1),
                    ("xai", 1),
                ];
                let mut seen = HashSet::new();
                let mut out = Vec::with_capacity(limit);
                for &(pid, quota) in plan {
                    if out.len() >= limit {
                        break;
                    }
                    let take = quota.min(limit - out.len());
                    for m in self.pick_latest_for_provider(pid, take, None) {
                        if seen.insert(m.id.to_ascii_lowercase()) {
                            out.push(m);
                        }
                    }
                }
                if out.len() < limit {
                    for m in self.pick_latest_for_provider("openai", limit, None) {
                        if seen.insert(m.id.to_ascii_lowercase()) {
                            out.push(m);
                            if out.len() >= limit {
                                break;
                            }
                        }
                    }
                }
                out
            }
        }
    }

    fn pick_latest_for_provider(
        &self,
        provider_id: &str,
        limit: usize,
        extra_filter: Option<fn(&CatalogModel) -> bool>,
    ) -> Vec<CatalogModel> {
        let Some(entry) = self.providers.get(&provider_id.to_ascii_lowercase()) else {
            return Vec::new();
        };
        let indices = &entry.indices;

        let candidates: Vec<&CatalogModel> = indices
            .iter()
            .filter_map(|&i| self.all_models.get(i))
            .filter(|m| is_recommendable_chat_model(m))
            .filter(|m| extra_filter.map(|f| f(m)).unwrap_or(true))
            .collect();

        let mut picked = Vec::with_capacity(limit);
        let mut seen_ids = HashSet::new();
        let mut seen_families = HashSet::new();

        // Pass 1: at most 1 newest model per family for tier diversity.
        for m in &candidates {
            if picked.len() >= limit {
                break;
            }
            let fam = normalized_family_key(m);
            if seen_families.insert(fam) && seen_ids.insert(m.id.to_ascii_lowercase()) {
                picked.push((*m).clone());
            }
        }

        // Pass 2: if unique families < limit (e.g., Google Gemini 4 lineup shares `gemini` family),
        // fill remaining slots with next newest distinct models.
        if picked.len() < limit {
            for m in &candidates {
                if picked.len() >= limit {
                    break;
                }
                if seen_ids.insert(m.id.to_ascii_lowercase()) {
                    picked.push((*m).clone());
                }
            }
        }

        // Pass 3: relaxed fallback if strict filter left nothing (e.g. niche provider with preview-only models).
        if picked.is_empty() {
            for &i in indices {
                if picked.len() >= limit {
                    break;
                }
                if let Some(m) = self.all_models.get(i) {
                    if m.status.as_deref() != Some("deprecated")
                        && m.text_output
                        && seen_ids.insert(m.id.to_ascii_lowercase())
                    {
                        picked.push(m.clone());
                    }
                }
            }
        }

        picked
    }
}

/// Persistent + remotely refreshable wrapper around [`ModelsCatalog`].
pub struct ModelsCatalogService {
    cache_path: PathBuf,
    catalog: Arc<ArcSwap<ModelsCatalog>>,
    refresh_lock: tokio::sync::Mutex<()>,
}

impl ModelsCatalogService {
    /// Load cached catalog from `<data_dir>/models_dev_cache.json`, falling back
    /// to the embedded snapshot, and publish it to the process-wide catalog used
    /// by capability inference.
    pub fn load(data_dir: &Path) -> Self {
        let cache_path = data_dir.join(CATALOG_CACHE_FILENAME);
        let initial = load_from_disk(&cache_path).unwrap_or_else(ModelsCatalog::from_embedded);
        let arc = Arc::new(initial);
        set_global_catalog(arc.clone());
        Self {
            cache_path,
            catalog: Arc::new(ArcSwap::from(arc)),
            refresh_lock: tokio::sync::Mutex::new(()),
        }
    }

    pub fn current(&self) -> Arc<ModelsCatalog> {
        self.catalog.load_full()
    }

    pub fn meta(&self) -> ModelsCatalogMeta {
        self.current().meta()
    }

    /// Refresh from `https://models.dev/api.json` (or custom URL in tests).
    /// When `force` is `false`, returns immediately if the local cache is fresh.
    pub async fn refresh(
        &self,
        client: &reqwest::Client,
        force: bool,
    ) -> anyhow::Result<ModelsCatalogMeta> {
        self.refresh_from_url(client, MODELS_DEV_API_URL, force)
            .await
    }

    pub async fn refresh_from_url(
        &self,
        client: &reqwest::Client,
        url: &str,
        force: bool,
    ) -> anyhow::Result<ModelsCatalogMeta> {
        let _guard = self.refresh_lock.lock().await;
        let current = self.current();
        if !force && !current.is_stale() {
            return Ok(current.meta());
        }

        let mut req = client
            .get(url)
            .timeout(Duration::from_secs(20))
            .header(reqwest::header::ACCEPT, "application/json")
            .header(reqwest::header::USER_AGENT, "Keypool/0.1 (models.dev sync)");

        if let Some(etag) = current.etag() {
            req = req.header(reqwest::header::IF_NONE_MATCH, etag);
        }

        let resp = req.send().await?;
        let now_rfc3339 = Utc::now().to_rfc3339();

        if resp.status() == reqwest::StatusCode::NOT_MODIFIED {
            let mut updated_snapshot = current.to_snapshot();
            updated_snapshot.source = CatalogSource::Cache;
            updated_snapshot.fetched_at = Some(now_rfc3339);
            if let Err(err) = save_to_disk(&self.cache_path, &updated_snapshot) {
                tracing::warn!(error = %err, "failed to touch models.dev cache timestamp");
            }
            let updated = Arc::new(ModelsCatalog::from_snapshot(updated_snapshot));
            self.catalog.store(updated.clone());
            set_global_catalog(updated.clone());
            return Ok(updated.meta());
        }

        if !resp.status().is_success() {
            anyhow::bail!("models.dev returned HTTP {}", resp.status().as_u16());
        }

        let etag = resp
            .headers()
            .get(reqwest::header::ETAG)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let body = resp.text().await?;
        let parsed = ModelsCatalog::from_models_dev_api_json(&body, etag, Some(now_rfc3339))?;

        if let Err(err) = save_to_disk(&self.cache_path, &parsed.to_snapshot()) {
            tracing::warn!(error = %err, "failed to persist models.dev cache to disk");
        }

        let arc = Arc::new(parsed);
        self.catalog.store(arc.clone());
        set_global_catalog(arc.clone());
        Ok(arc.meta())
    }
}

// ── Global Process-Wide Catalog (for `capabilities.rs`) ─────────────────────

static GLOBAL_CATALOG: OnceLock<ArcSwap<ModelsCatalog>> = OnceLock::new();

pub fn global_catalog() -> Arc<ModelsCatalog> {
    GLOBAL_CATALOG
        .get_or_init(|| ArcSwap::from_pointee(ModelsCatalog::from_embedded()))
        .load_full()
}

pub fn set_global_catalog(catalog: Arc<ModelsCatalog>) {
    let slot = GLOBAL_CATALOG.get_or_init(|| ArcSwap::from(catalog.clone()));
    slot.store(catalog);
}

// ── Persistence Helpers ─────────────────────────────────────────────────────

fn load_from_disk(path: &Path) -> Option<ModelsCatalog> {
    let raw = std::fs::read_to_string(path).ok()?;
    let mut snapshot: CompactCatalogSnapshot = serde_json::from_str(&raw).ok()?;
    if (snapshot.version != CATALOG_SCHEMA_VERSION
        && snapshot.version != LEGACY_CATALOG_SCHEMA_VERSION)
        || snapshot.providers.is_empty()
    {
        return None;
    }
    let needs_upgrade = snapshot.version != CATALOG_SCHEMA_VERSION;
    snapshot.source = CatalogSource::Cache;
    let catalog = ModelsCatalog::from_snapshot(snapshot);
    if needs_upgrade {
        // Rewrite legacy uncompacted v1 cache (~4 MB) into the compact v2 layout (~500 KB).
        let _ = save_to_disk(path, &catalog.to_snapshot());
    }
    Some(catalog)
}

fn save_to_disk(path: &Path, snapshot: &CompactCatalogSnapshot) -> anyhow::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    let encoded = serde_json::to_vec(snapshot)?;
    std::fs::write(&tmp, encoded)?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

// ── Filtering, Normalization & Ranking Helpers ──────────────────────────────

fn is_curated_full_provider(pid: &str) -> bool {
    CURATED_FULL_PROVIDERS
        .iter()
        .any(|p| p.eq_ignore_ascii_case(pid))
}

/// Prunes thousands of redundant copycat model entries from uncurated third-party
/// aggregator gateways while preserving:
/// - 100% of curated first-party and major platform providers,
/// - every provider's host mapping and top `MAX_UNCURATED_GATEWAY_MODELS` freshest models,
/// - any model whose canonical bare ID does not already exist in a curated provider.
fn compact_snapshot_in_place(snapshot: &mut CompactCatalogSnapshot) {
    snapshot.version = CATALOG_SCHEMA_VERSION;

    let mut known_bare_ids: HashSet<String> = HashSet::new();
    for (pid, provider) in &snapshot.providers {
        if is_curated_full_provider(pid) {
            for m in &provider.models {
                let bare = canonical_lookup_key(&m.id.to_ascii_lowercase());
                if !bare.is_empty() {
                    known_bare_ids.insert(bare);
                }
            }
        }
    }

    for (pid, provider) in &mut snapshot.providers {
        if is_curated_full_provider(pid) || provider.models.len() <= MAX_UNCURATED_GATEWAY_MODELS {
            continue;
        }
        provider.models.sort_by(compare_models_freshness);
        let old_models = std::mem::take(&mut provider.models);
        let mut kept = Vec::with_capacity(MAX_UNCURATED_GATEWAY_MODELS);
        for m in old_models {
            if kept.len() < MAX_UNCURATED_GATEWAY_MODELS {
                let bare = canonical_lookup_key(&m.id.to_ascii_lowercase());
                if !bare.is_empty() {
                    known_bare_ids.insert(bare);
                }
                kept.push(m);
                continue;
            }
            let bare = canonical_lookup_key(&m.id.to_ascii_lowercase());
            if !bare.is_empty() && known_bare_ids.insert(bare) {
                kept.push(m);
            }
        }
        provider.models = kept;
    }
}

#[inline]
fn contains_ignore_ascii_case(haystack: &str, needle_lower: &str) -> bool {
    let n = needle_lower.as_bytes();
    let h = haystack.as_bytes();
    if n.is_empty() {
        return true;
    }
    if n.len() > h.len() {
        return false;
    }
    h.windows(n.len()).any(|w| w.eq_ignore_ascii_case(n))
}

#[inline]
fn starts_with_ignore_ascii_case(haystack: &str, prefix_lower: &str) -> bool {
    let p = prefix_lower.as_bytes();
    let h = haystack.as_bytes();
    h.len() >= p.len() && h[..p.len()].eq_ignore_ascii_case(p)
}

fn is_noisy_variant_id_case_insensitive(id: &str) -> bool {
    if starts_with_ignore_ascii_case(id, "stealth/")
        || contains_ignore_ascii_case(id, ":free")
        || contains_ignore_ascii_case(id, ":beta")
    {
        return true;
    }
    NOISY_VARIANT_SUBSTRINGS
        .iter()
        .any(|pat| contains_ignore_ascii_case(id, pat))
}

fn is_first_party_provider(pid: &str) -> bool {
    FIRST_PARTY_PROVIDERS
        .iter()
        .any(|p| p.eq_ignore_ascii_case(pid))
}

fn provider_priority(pid: &str) -> usize {
    FIRST_PARTY_PROVIDERS
        .iter()
        .position(|p| p.eq_ignore_ascii_case(pid))
        .unwrap_or(FIRST_PARTY_PROVIDERS.len() + 1)
}

fn update_best_lookup(
    map: &mut HashMap<String, usize>,
    key: String,
    candidate_idx: usize,
    all_models: &[CatalogModel],
) {
    match map.get(&key).copied() {
        None => {
            map.insert(key, candidate_idx);
        }
        Some(existing_idx) => {
            let existing = &all_models[existing_idx];
            let candidate = &all_models[candidate_idx];
            let existing_key = (
                provider_priority(&existing.provider_id),
                existing.status.as_deref() == Some("deprecated"),
            );
            let candidate_key = (
                provider_priority(&candidate.provider_id),
                candidate.status.as_deref() == Some("deprecated"),
            );
            if candidate_key < existing_key {
                map.insert(key, candidate_idx);
            }
        }
    }
}

fn compare_models_freshness(a: &CatalogModel, b: &CatalogModel) -> std::cmp::Ordering {
    let a_dep = a.status.as_deref() == Some("deprecated");
    let b_dep = b.status.as_deref() == Some("deprecated");
    a_dep
        .cmp(&b_dep)
        .then_with(|| {
            b.release_date
                .as_deref()
                .unwrap_or("")
                .cmp(a.release_date.as_deref().unwrap_or(""))
        })
        .then_with(|| has_date_suffix(&a.id).cmp(&has_date_suffix(&b.id)))
        .then_with(|| a.id.len().cmp(&b.id.len()))
        .then_with(|| a.id.cmp(&b.id))
}

fn is_recommendable_chat_model(m: &CatalogModel) -> bool {
    if matches!(m.status.as_deref(), Some("deprecated" | "alpha")) {
        return false;
    }
    if !m.text_output || m.non_text_output {
        return false;
    }
    let lower = m.id.to_ascii_lowercase();
    !is_noisy_variant_id(&lower)
}

const NOISY_VARIANT_SUBSTRINGS: &[&str] = &[
    "-healthcare",
    "-preview",
    "-exp",
    "-latest",
    "-live",
    "-realtime",
    "-embed",
    "embedding",
    "-rerank",
    "reranker",
    "-tts",
    "-stt",
    "-audio",
    "whisper",
    "moderation",
    "-image",
    "-video",
    "transcribe",
    "-deep-research",
    "-computer-use",
    "-search-",
    "-guard",
    "-shield",
    "safeguard",
    "dall-e",
    "imagen",
    "veo-",
    "sora-",
    "lyria",
    "-ocr",
    "-asr",
    "-mt",
];

fn is_noisy_variant_id(lower: &str) -> bool {
    if lower.starts_with("stealth/") || lower.contains(":free") || lower.contains(":beta") {
        return true;
    }
    NOISY_VARIANT_SUBSTRINGS
        .iter()
        .any(|pat| lower.contains(pat))
}

fn has_date_suffix(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.len() >= 9
        && bytes[bytes.len() - 9] == b'-'
        && bytes[bytes.len() - 8..].iter().all(u8::is_ascii_digit)
    {
        return true;
    }
    if bytes.len() >= 11
        && bytes[bytes.len() - 11] == b'-'
        && bytes[bytes.len() - 10..bytes.len() - 6]
            .iter()
            .all(u8::is_ascii_digit)
        && bytes[bytes.len() - 6] == b'-'
        && bytes[bytes.len() - 5..bytes.len() - 3]
            .iter()
            .all(u8::is_ascii_digit)
        && bytes[bytes.len() - 3] == b'-'
        && bytes[bytes.len() - 2..].iter().all(u8::is_ascii_digit)
    {
        return true;
    }
    false
}

fn normalized_family_key(m: &CatalogModel) -> String {
    if let Some(fam) = m.family.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        return fam.to_ascii_lowercase();
    }
    canonical_lookup_key(&m.id.to_ascii_lowercase())
}

fn strip_model_namespace(lower: &str) -> &str {
    let s = lower.strip_prefix("models/").unwrap_or(lower);
    match s.rsplit_once('/') {
        Some((_, tail)) if !tail.is_empty() => tail,
        _ => s,
    }
}

fn canonical_lookup_key(lower: &str) -> String {
    let mut s = strip_model_namespace(lower).to_string();
    // Strip OpenRouter-style `:free` / `:thinking` suffixes
    if let Some((head, _)) = s.split_once(':') {
        s = head.to_string();
    }
    // Strip trailing `-YYYY-MM-DD`
    if s.len() > 11 && has_date_suffix(&s) {
        let bytes = s.as_bytes();
        if bytes[s.len() - 11] == b'-' && bytes[s.len() - 6] == b'-' {
            s.truncate(s.len() - 11);
        } else if bytes[s.len() - 9] == b'-' {
            s.truncate(s.len() - 9);
        }
    }
    s
}

fn map_known_host_to_provider(host_lower: &str) -> Option<&'static str> {
    match host_lower {
        "api.openai.com" => Some("openai"),
        "api.anthropic.com" => Some("anthropic"),
        "generativelanguage.googleapis.com" => Some("google"),
        "openrouter.ai" => Some("openrouter"),
        "api.deepseek.com" | "deepseek.com" => Some("deepseek"),
        "api.x.ai" => Some("xai"),
        "api.groq.com" => Some("groq"),
        "integrate.api.nvidia.com" => Some("nvidia"),
        "api.siliconflow.cn" | "api.siliconflow.com" => Some("siliconflow"),
        "dashscope.aliyuncs.com" => Some("alibaba-cn"),
        "dashscope-intl.aliyuncs.com" => Some("alibaba"),
        "api.mistral.ai" => Some("mistral"),
        "router.huggingface.co" | "api-inference.huggingface.co" => Some("huggingface"),
        "api.moonshot.cn" => Some("moonshotai-cn"),
        "api.moonshot.ai" => Some("moonshotai"),
        "open.bigmodel.cn" => Some("zhipuai"),
        "api.z.ai" => Some("zai"),
        "api.minimax.io" => Some("minimax"),
        "api.minimaxi.com" | "api.minimax.chat" => Some("minimax-cn"),
        "api.together.xyz" => Some("togetherai"),
        "api.fireworks.ai" => Some("fireworks-ai"),
        "api.perplexity.ai" => Some("perplexity"),
        "api.cohere.com" | "api.cohere.ai" => Some("cohere"),
        _ => None,
    }
}

fn map_vendor_hint_to_provider(hint_lower: &str) -> Option<&'static str> {
    if hint_lower.contains("new api")
        || hint_lower.contains("one api")
        || hint_lower.contains("custom")
        || hint_lower.contains("relay")
        || hint_lower.contains("ollama")
    {
        return None;
    }
    if hint_lower.contains("openrouter") {
        Some("openrouter")
    } else if hint_lower.contains("openai") {
        Some("openai")
    } else if hint_lower.contains("anthropic") || hint_lower.contains("claude") {
        Some("anthropic")
    } else if hint_lower.contains("gemini") || hint_lower.contains("google") {
        Some("google")
    } else if hint_lower.contains("deepseek") {
        Some("deepseek")
    } else if hint_lower.contains("xai") || hint_lower.contains("grok") {
        Some("xai")
    } else if hint_lower.contains("groq") {
        Some("groq")
    } else if hint_lower.contains("nvidia") {
        Some("nvidia")
    } else if hint_lower.contains("siliconflow") || hint_lower.contains("硅基") {
        Some("siliconflow")
    } else if hint_lower.contains("qwen")
        || hint_lower.contains("dashscope")
        || hint_lower.contains("alibaba")
        || hint_lower.contains("通义")
    {
        Some("alibaba-cn")
    } else if hint_lower.contains("mistral") {
        Some("mistral")
    } else if hint_lower.contains("hugging") {
        Some("huggingface")
    } else if hint_lower.contains("moonshot") || hint_lower.contains("kimi") {
        Some("moonshotai-cn")
    } else if hint_lower.contains("zhipu")
        || hint_lower.contains("glm")
        || hint_lower.contains("智谱")
    {
        Some("zhipuai")
    } else if hint_lower.contains("minimax") {
        Some("minimax")
    } else if hint_lower.contains("together") {
        Some("togetherai")
    } else if hint_lower.contains("fireworks") {
        Some("fireworks-ai")
    } else if hint_lower.contains("perplexity") {
        Some("perplexity")
    } else if hint_lower.contains("cohere") {
        Some("cohere")
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_catalog_loads_and_filters_healthcare_variants() {
        let catalog = ModelsCatalog::from_embedded();
        let rec = catalog.recommend(
            Some("https://api.openai.com/v1"),
            Some("OpenAI"),
            ProtocolKind::OpenAiChat,
            5,
        );
        assert_eq!(rec.matched_provider_id.as_deref(), Some("openai"));
        assert!(!rec.models.is_empty());
        assert!(
            rec.models.iter().all(|m| !m.id.contains("healthcare")),
            "vertical healthcare variants must be excluded: {:?}",
            rec.models.iter().map(|m| &m.id).collect::<Vec<_>>()
        );
        assert!(rec.models.iter().any(|m| m.id.starts_with("gpt-6")));
    }

    #[test]
    fn provider_aware_recommendations_match_deepseek_and_google() {
        let catalog = ModelsCatalog::from_embedded();

        let ds = catalog.recommend(
            Some("https://api.deepseek.com/v1"),
            None,
            ProtocolKind::OpenAiChat,
            5,
        );
        assert_eq!(ds.matched_provider_id.as_deref(), Some("deepseek"));
        assert!(!ds.models.is_empty());
        assert!(ds.models.iter().all(|m| m.provider_id == "deepseek"));

        let gem = catalog.recommend(
            Some("https://generativelanguage.googleapis.com"),
            None,
            ProtocolKind::GeminiNative,
            5,
        );
        assert_eq!(gem.matched_provider_id.as_deref(), Some("google"));
        assert!(gem.models.len() >= 4);
        assert!(gem
            .models
            .iter()
            .all(|m| !m.id.contains("image") && !m.id.contains("live")));
    }

    #[test]
    fn generic_relay_openai_chat_returns_cross_lab_flagship_mix() {
        let catalog = ModelsCatalog::from_embedded();
        let rec = catalog.recommend(
            Some("https://my-custom-relay.example.com/v1"),
            Some("New API"),
            ProtocolKind::OpenAiChat,
            5,
        );
        assert_eq!(rec.matched_provider_id, None);
        let providers: HashSet<&str> = rec.models.iter().map(|m| m.provider_id.as_str()).collect();
        assert!(providers.contains("openai"));
        assert!(providers.contains("anthropic"));
        assert!(providers.contains("google"));
        assert!(providers.contains("deepseek"));
    }

    #[test]
    fn search_prioritizes_matched_provider_and_fuzzy_matches() {
        let catalog = ModelsCatalog::from_embedded();
        let results = catalog.search(
            "claude",
            Some("https://api.anthropic.com"),
            None,
            Some(ProtocolKind::AnthropicMessages),
            6,
        );
        assert!(!results.is_empty());
        assert_eq!(results[0].provider_id, "anthropic");
        assert!(results[0].id.contains("claude"));
    }

    #[test]
    fn lookup_handles_prefixed_and_dated_model_ids() {
        let catalog = ModelsCatalog::from_embedded();
        let exact = catalog.lookup("gpt-6.2-astra", None, None);
        assert!(exact.is_some());
        let openai_scoped = catalog.lookup(
            "openai/gpt-6.2-astra",
            Some("https://api.openai.com/v1"),
            None,
        );
        assert_eq!(openai_scoped.map(|m| m.id.as_str()), Some("gpt-6.2-astra"));
        let custom_prefixed = catalog.lookup("custom-org/gpt-6.2-astra", None, None);
        assert_eq!(
            custom_prefixed.map(|m| m.id.as_str()),
            Some("gpt-6.2-astra")
        );
        let dated = catalog.lookup("gpt-6.2-astra-2026-11-17", None, None);
        assert_eq!(dated.map(|m| m.id.as_str()), Some("gpt-6.2-astra"));
    }

    #[test]
    fn parses_raw_models_dev_api_json_correctly() {
        let raw = r#"{
            "openai": {
                "id": "openai",
                "name": "OpenAI",
                "npm": "@ai-sdk/openai",
                "models": {
                    "gpt-9-omni": {
                        "id": "gpt-9-omni",
                        "name": "GPT-9 Omni",
                        "family": "gpt-omni",
                        "release_date": "2027-01-01",
                        "reasoning": true,
                        "tool_call": true,
                        "structured_output": true,
                        "attachment": true,
                        "modalities": { "input": ["text", "image", "pdf"], "output": ["text"] },
                        "limit": { "context": 2000000, "output": 256000 },
                        "cost": { "input": 3.0, "output": 15.0, "cache_read": 0.3 }
                    }
                }
            }
        }"#;
        let parsed = ModelsCatalog::from_models_dev_api_json(
            raw,
            Some("\"abc\"".into()),
            Some("2027-01-01T00:00:00Z".into()),
        )
        .expect("parse raw api.json");
        let m = parsed.lookup("gpt-9-omni", None, None).expect("found");
        assert!(m.vision);
        assert!(m.pdf);
        assert!(m.reasoning);
        assert!(m.tool_call);
        assert_eq!(m.context_limit, Some(2_000_000));
        assert_eq!(m.input_cost_per_m, Some(3.0));
    }

    #[test]
    fn compacts_bloated_uncurated_gateways_while_keeping_unique_models_and_hosts() {
        let mut openai_models = Vec::new();
        for i in 0..30 {
            openai_models.push(CatalogModel {
                id: format!("gpt-test-{i}"),
                name: format!("GPT Test {i}"),
                provider_id: "openai".into(),
                provider_name: "OpenAI".into(),
                family: None,
                release_date: Some("2026-06-01".into()),
                knowledge: None,
                status: None,
                reasoning: false,
                tool_call: true,
                structured_output: true,
                attachment: false,
                vision: false,
                pdf: false,
                text_output: true,
                non_text_output: false,
                context_limit: Some(128_000),
                output_limit: Some(16_384),
                input_cost_per_m: None,
                output_cost_per_m: None,
                cache_read_cost_per_m: None,
            });
        }

        let mut reseller_models = openai_models
            .iter()
            .cloned()
            .map(|mut m| {
                m.provider_id = "some-reseller-gateway".into();
                m.provider_name = "Some Reseller".into();
                m
            })
            .collect::<Vec<_>>();
        reseller_models.push(CatalogModel {
            id: "exclusive-reseller-llm-70b".into(),
            name: "Exclusive Reseller 70B".into(),
            provider_id: "some-reseller-gateway".into(),
            provider_name: "Some Reseller".into(),
            release_date: Some("2024-01-01".into()),
            ..openai_models[0].clone()
        });

        let mut providers = BTreeMap::new();
        providers.insert(
            "openai".into(),
            CatalogProvider {
                id: "openai".into(),
                name: "OpenAI".into(),
                api: Some("https://api.openai.com/v1".into()),
                npm: None,
                models: openai_models,
            },
        );
        providers.insert(
            "some-reseller-gateway".into(),
            CatalogProvider {
                id: "some-reseller-gateway".into(),
                name: "Some Reseller".into(),
                api: Some("https://api.some-reseller.example/v1".into()),
                npm: None,
                models: reseller_models,
            },
        );

        let catalog = ModelsCatalog::from_snapshot(CompactCatalogSnapshot {
            version: 1,
            source: CatalogSource::Cache,
            etag: None,
            fetched_at: None,
            providers,
        });

        // Curated OpenAI keeps all 30; uncurated reseller keeps top 6 + 1 unique = 7.
        assert_eq!(catalog.meta().model_count, 30 + 7);
        assert_eq!(
            catalog
                .resolve_provider_id(Some("https://api.some-reseller.example/v1"), None)
                .as_deref(),
            Some("some-reseller-gateway")
        );
        assert!(catalog
            .lookup("exclusive-reseller-llm-70b", None, None)
            .is_some());
    }
}
