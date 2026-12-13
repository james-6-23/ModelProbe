//! Endpoint Lab probe-run history (migrations v10 + v11 + v14).
//!
//! A run is one `probe_runs` row (where, how, when, totals) plus one
//! `probe_run_models` row per tested model carrying the full
//! [`ProbeModelResult`] as JSON. Since v14, `probe_runs` stores the run's
//! `api_key` inside the local 0600 SQLite database (mirroring
//! `endpoint_presets.api_key`) so runs can be re-tested without re-pasting.
//! Plaintext keys are never returned over IPC: summaries only expose
//! `key_masked` and `has_key`, and Rust resolves `EndpointAuth::HistoryRun`
//! with strict host-binding enforcement.
//!
//! Retention: after every insert the oldest *unpinned* runs beyond
//! [`MAX_UNPINNED_PROBE_RUNS`] are deleted (their model rows cascade).
//! Pinned runs are kept until the user deletes them.

use std::collections::BTreeMap;
use std::str::FromStr;

use chrono::{DateTime, Utc};
use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, OptionalExtension, Row};
use serde::Deserialize;
use serde::Serialize;
use uuid::Uuid;

use super::{decode_ts, encode_ts, Store};
use crate::tester::{
    BalanceSnapshot, CapabilityKey, ErrorCategoryCount, ModelProbeRecord, ModelRecordPage,
    ProbeErrorCategory, ProbeHistoryOutcome, ProbeHistoryPage, ProbeHistoryQuery,
    ProbeHistoryStats, ProbeModelResult, ProbeModelStatus, ProbeProfile, ProbeRunDetail,
    ProbeRunSummary, ProtocolKind, SecretString,
};
use crate::{Error, Result};

/// Unpinned runs kept after pruning. Each run is a few KB per model.
pub const MAX_UNPINNED_PROBE_RUNS: usize = 1000;

const DEFAULT_PAGE_SIZE: usize = 50;
const MAX_PAGE_SIZE: usize = 500;

#[derive(Debug, Clone)]
pub struct InsertProbeRunInput {
    pub preset_id: Option<String>,
    pub host: String,
    pub base_url: String,
    pub protocol: ProtocolKind,
    pub vendor_hint: Option<String>,
    /// Stored in local 0600 SQLite (`probe_runs.api_key`); never returned over IPC.
    pub api_key: Option<SecretString>,
    pub key_masked: Option<String>,
    pub models_total: usize,
    pub models_passed: usize,
    pub models_failed: usize,
    pub summary_json: String,
    pub profile: Option<ProbeProfile>,
    pub custom_prompt: Option<String>,
    pub language: Option<String>,
    pub concurrency: Option<usize>,
    pub active_capabilities: Vec<CapabilityKey>,
    pub raw_url_mode: bool,
    pub started_at: Option<DateTime<Utc>>,
    pub duration_ms: Option<u64>,
    pub cancelled: bool,
    /// Wire-client identity override the run presented; `None` = default UA.
    pub client_identity: Option<String>,
    pub balance: Option<BalanceSnapshot>,
    /// Full per-model results, in the order they were requested.
    pub results: Vec<ProbeModelResult>,
}

impl InsertProbeRunInput {
    /// A run with only the v10 fields filled in; the rest default to empty.
    pub fn basic(
        host: impl Into<String>,
        base_url: impl Into<String>,
        protocol: ProtocolKind,
    ) -> Self {
        Self {
            preset_id: None,
            host: host.into(),
            base_url: base_url.into(),
            protocol,
            vendor_hint: None,
            api_key: None,
            key_masked: None,
            models_total: 0,
            models_passed: 0,
            models_failed: 0,
            summary_json: "{}".into(),
            profile: None,
            custom_prompt: None,
            language: None,
            concurrency: None,
            active_capabilities: Vec::new(),
            raw_url_mode: false,
            started_at: None,
            duration_ms: None,
            cancelled: false,
            client_identity: None,
            balance: None,
            results: Vec::new(),
        }
    }
}

const RUN_COLUMNS: &str = "id, preset_id, host, base_url, protocol, vendor_hint, key_masked,
    models_total, models_passed, models_failed, summary_json, created_at,
    profile, custom_prompt, language, concurrency, active_capabilities, raw_url_mode,
    started_at, duration_ms, cancelled, models_mismatch, pinned,
    EXISTS (SELECT 1 FROM probe_run_models m WHERE m.run_id = probe_runs.id),
    (api_key IS NOT NULL AND TRIM(api_key) != ''),
    client_identity";

/// Serialise a unit enum to its serde wire string (`"identity"`, `"vision"`).
fn wire_str<T: Serialize>(value: &T) -> Option<String> {
    serde_json::to_value(value)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
}

fn from_wire_str<T: for<'de> Deserialize<'de>>(raw: &str) -> Option<T> {
    serde_json::from_value(serde_json::Value::String(raw.to_owned())).ok()
}

/// Free-text search: whitespace-separated terms must all match (AND); a term
/// may list `|`-separated alternatives (OR). Each alternative is looked up in
/// the run's host, URL, vendor, masked key, client identity and preset label,
/// and in every recorded model's ID, returned model, error detail, error
/// category and exact HTTP status.
fn search_clause(search: &str) -> (Option<String>, Vec<SqlValue>) {
    let mut term_sqls: Vec<String> = Vec::new();
    let mut args: Vec<SqlValue> = Vec::new();

    for term in search.split_whitespace() {
        let alternatives: Vec<&str> = term
            .split('|')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect();
        if alternatives.is_empty() {
            continue;
        }
        let mut alt_sqls: Vec<&'static str> = Vec::new();
        for alt in alternatives {
            let pattern = format!("%{}%", escape_like(alt));
            alt_sqls.push(
                "(host LIKE ? ESCAPE '\\' OR base_url LIKE ? ESCAPE '\\'
                  OR IFNULL(vendor_hint, '') LIKE ? ESCAPE '\\'
                  OR IFNULL(key_masked, '') LIKE ? ESCAPE '\\'
                  OR IFNULL(client_identity, '') LIKE ? ESCAPE '\\'
                  OR EXISTS (SELECT 1 FROM endpoint_presets p
                             WHERE p.id = probe_runs.preset_id AND p.label LIKE ? ESCAPE '\\')
                  OR EXISTS (SELECT 1 FROM probe_run_models m INDEXED BY idx_probe_run_models_summary
                             WHERE m.run_id = probe_runs.id
                               AND (m.model_id LIKE ? ESCAPE '\\'
                                    OR IFNULL(m.returned_model, '') LIKE ? ESCAPE '\\'
                                    OR IFNULL(m.error_detail, '') LIKE ? ESCAPE '\\'
                                    OR IFNULL(m.error_category, '') LIKE ? ESCAPE '\\'
                                    OR m.http_status = ?))
                  OR (NOT EXISTS (SELECT 1 FROM probe_run_models m WHERE m.run_id = probe_runs.id)
                      AND summary_json LIKE ? ESCAPE '\\'))",
            );
            for _ in 0..10 {
                args.push(SqlValue::Text(pattern.clone()));
            }
            args.push(SqlValue::Text(alt.to_owned()));
            args.push(SqlValue::Text(pattern));
        }
        term_sqls.push(format!("({})", alt_sqls.join(" OR ")));
    }

    if term_sqls.is_empty() {
        (None, args)
    } else {
        (Some(term_sqls.join(" AND ")), args)
    }
}

/// Run-level WHERE clauses plus bind args for the run and model views.
fn history_filter_clauses(query: &ProbeHistoryQuery) -> (String, Vec<SqlValue>) {
    let mut clauses: Vec<String> = Vec::new();
    let mut args: Vec<SqlValue> = Vec::new();

    if let Some(search) = query.search.as_deref() {
        let (sql, term_args) = search_clause(search);
        if let Some(sql) = sql {
            clauses.push(sql);
            args.extend(term_args);
        }
    }
    if let Some(model_id) = query
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let json_token_pattern = format!("%\"{}\"%", escape_like(model_id));
        clauses.push(
            "(EXISTS (SELECT 1 FROM probe_run_models m
                      WHERE m.run_id = probe_runs.id AND m.model_id = ?)
              OR (NOT EXISTS (SELECT 1 FROM probe_run_models m WHERE m.run_id = probe_runs.id)
                  AND summary_json LIKE ? ESCAPE '\\'))"
                .into(),
        );
        args.push(SqlValue::Text(model_id.to_owned()));
        args.push(SqlValue::Text(json_token_pattern));
    }
    if let Some(category) = query.error_category.as_ref().and_then(wire_str) {
        clauses.push(
            "(EXISTS (SELECT 1 FROM probe_run_models m INDEXED BY idx_probe_run_models_summary
                      WHERE m.run_id = probe_runs.id
                        AND m.error_category = ?)
              OR (NOT EXISTS (SELECT 1 FROM probe_run_models m WHERE m.run_id = probe_runs.id)
                  AND summary_json LIKE ? ESCAPE '\\'))"
                .into(),
        );
        args.push(SqlValue::Text(category.clone()));
        args.push(SqlValue::Text(format!(
            "%\"errorCategory\":\"{}\"%",
            escape_like(&category)
        )));
    }
    match query.outcome {
        ProbeHistoryOutcome::All => {}
        ProbeHistoryOutcome::AllPassed => {
            clauses.push("(models_failed = 0 AND models_passed > 0)".into())
        }
        ProbeHistoryOutcome::HasFailed => clauses.push("models_failed > 0".into()),
        ProbeHistoryOutcome::HasMismatch => clauses.push("models_mismatch > 0".into()),
    }
    if let Some(protocol) = query.protocol {
        clauses.push("protocol = ?".into());
        args.push(SqlValue::Text(protocol.as_wire_str().to_owned()));
    }
    if let Some(since) = query.since {
        clauses.push("created_at >= ?".into());
        args.push(SqlValue::Text(encode_ts(since)));
    }
    if query.pinned_only {
        clauses.push("pinned = 1".into());
    }

    let where_sql = if clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", clauses.join(" AND "))
    };
    (where_sql, args)
}

/// Drop the heavy exchange fields from a ledger record: the run detail still
/// serves them; the table only reads telemetry, tokens and the preview.
fn slim_ledger_result(mut result: ProbeModelResult) -> ProbeModelResult {
    result.full_reply = None;
    result.response_headers = BTreeMap::new();
    result.request_url = None;
    result.request_headers = BTreeMap::new();
    result.request_body = None;
    result.response_body = None;
    result
}

fn run_page(
    conn: &rusqlite::Connection,
    where_sql: &str,
    mut args: Vec<SqlValue>,
    limit: usize,
    offset: usize,
) -> Result<Vec<ProbeRunSummary>> {
    args.push(SqlValue::Integer(limit.clamp(1, MAX_PAGE_SIZE) as i64));
    args.push(SqlValue::Integer(offset.min(i64::MAX as usize) as i64));
    let mut stmt = conn.prepare(&format!(
        "SELECT {RUN_COLUMNS} FROM probe_runs {where_sql}
         ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?"
    ))?;
    let rows = stmt.query_map(params_from_iter(args.iter()), row_to_probe_run)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

impl Store {
    /// Lab and tray only need recent runs, without archive-wide statistics.
    pub fn list_probe_runs(&self, limit: Option<usize>) -> Result<Vec<ProbeRunSummary>> {
        run_page(
            &self.reader(),
            "",
            vec![],
            limit.unwrap_or(DEFAULT_PAGE_SIZE),
            0,
        )
    }

    /// Filtered, paged history plus aggregate totals for the whole filter.
    pub fn query_probe_runs(&self, query: &ProbeHistoryQuery) -> Result<ProbeHistoryPage> {
        let (where_sql, args) = history_filter_clauses(query);
        let limit = query.limit.unwrap_or(DEFAULT_PAGE_SIZE);
        let offset = query.offset.unwrap_or(0);

        // Keep the count, page and filter options on a single WAL snapshot
        // even if a background probe finishes between the reads.
        let mut conn = self.reader();
        let snapshot = conn.transaction()?;
        let stats = snapshot.query_row(
            &format!(
                "SELECT COUNT(*), IFNULL(SUM(models_total), 0), IFNULL(SUM(models_passed), 0),
                        IFNULL(SUM(models_failed), 0), IFNULL(SUM(models_mismatch), 0)
                 FROM probe_runs {where_sql}"
            ),
            params_from_iter(args.iter()),
            |r| {
                let n = |i: usize| r.get::<_, i64>(i).map(|v| v.max(0) as usize);
                Ok(ProbeHistoryStats {
                    runs: n(0)?,
                    models_total: n(1)?,
                    models_passed: n(2)?,
                    models_failed: n(3)?,
                    models_mismatch: n(4)?,
                })
            },
        )?;

        let items = if offset < stats.runs {
            run_page(&snapshot, &where_sql, args, limit, offset)?
        } else {
            vec![]
        };
        let available_models = collect_available_history_models(&snapshot)?;
        let available_error_categories = collect_error_category_counts(&snapshot)?;
        snapshot.commit()?;

        Ok(ProbeHistoryPage {
            items,
            total: stats.runs,
            stats,
            available_models,
            available_error_categories,
        })
    }

    /// Per-model ledger for the history "model view": every recorded model
    /// result across runs, newest run first, honouring the same filters the
    /// run list uses. Runs without `probe_run_models` rows (pre-v11) fall
    /// back to their compact `summary_json`.
    pub fn query_model_records(&self, query: &ProbeHistoryQuery) -> Result<ModelRecordPage> {
        // A mixed run can contain several actual protocols. Apply these three
        // predicates to the same model row, not separate run-level EXISTS tests.
        let (where_sql, mut args) = history_filter_clauses(&ProbeHistoryQuery {
            protocol: None,
            model: None,
            error_category: None,
            ..query.clone()
        });
        let mut filters = vec!["result_protocol IS NOT NULL"];
        if let Some(model) = query
            .model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            filters.push("model_id = ?");
            args.push(SqlValue::Text(model.to_owned()));
        }
        if let Some(category) = query.error_category.as_ref().and_then(wire_str) {
            filters.push("error_category = ?");
            args.push(SqlValue::Text(category));
        }
        if let Some(protocol) = query.protocol {
            filters.push("result_protocol = ?");
            args.push(SqlValue::Text(protocol.as_wire_str().to_owned()));
        }
        let model_filter = filters.join(" AND ");
        let limit = query
            .limit
            .unwrap_or(DEFAULT_PAGE_SIZE)
            .clamp(1, MAX_PAGE_SIZE);
        let offset = query.offset.unwrap_or(0).min(i64::MAX as usize);
        args.push(SqlValue::Integer(limit as i64));
        args.push(SqlValue::Integer(offset as i64));

        // Evaluate the (potentially expensive) free-text match once per run.
        // Only lightweight keys enter the sort. Fetch heavy exchange JSON for
        // the requested page, keeping totals even when the offset is past EOF.
        let conn = self.reader();
        let mut stmt = conn.prepare(&format!(
            "WITH runs AS MATERIALIZED (
                SELECT id, created_at FROM probe_runs {where_sql}
             ), entries AS (
                SELECT r.id, r.created_at, m.position, m.model_id, m.error_category, m.result_protocol
                FROM runs r
                CROSS JOIN probe_run_models m INDEXED BY idx_probe_run_models_summary
                WHERE m.run_id = r.id
                UNION ALL
                SELECT r.id, r.created_at, j.key, json_extract(j.value, '$.modelId'),
                       json_extract(j.value, '$.errorCategory'), json_extract(j.value, '$.protocol')
                FROM runs r JOIN probe_runs p ON p.id = r.id
                CROSS JOIN json_each(CASE WHEN json_valid(p.summary_json) THEN p.summary_json END, '$.results') j
                WHERE NOT EXISTS (SELECT 1 FROM probe_run_models m WHERE m.run_id = r.id)
                  AND j.type = 'object' AND typeof(j.key) = 'integer'
             ), matches AS MATERIALIZED (
                SELECT id, created_at, position FROM entries WHERE {model_filter}
             ), page AS (
                SELECT * FROM matches ORDER BY created_at DESC, id DESC, position LIMIT ? OFFSET ?
             )
             SELECT counts.total, page.id, p.host, p.base_url, p.vendor_hint, page.created_at,
                    m.result_json, CASE WHEN m.run_id IS NULL AND page.id IS NOT NULL
                       THEN json_extract(p.summary_json, '$.results[' || page.position || ']') END,
                    page.position
             FROM (SELECT COUNT(*) AS total FROM matches) counts
             LEFT JOIN page ON true
             LEFT JOIN probe_runs p ON p.id = page.id
             LEFT JOIN probe_run_models m ON m.run_id = page.id AND m.position = page.position
             ORDER BY page.created_at DESC, page.id DESC, page.position"
        ))?;
        let mut rows = stmt.query(params_from_iter(args.iter()))?;
        let mut total = 0;
        let mut records = Vec::with_capacity(limit);
        while let Some(row) = rows.next()? {
            total = row.get(0)?;
            let Some(run_id) = row.get::<_, Option<String>>(1)? else {
                break;
            };
            let parsed = match row.get::<_, Option<String>>(6)? {
                Some(raw) => serde_json::from_str::<ProbeModelResult>(&raw),
                None => serde_json::from_str::<LegacyModelSummary>(&row.get::<_, String>(7)?)
                    .map(ProbeModelResult::from),
            };
            let Ok(result) = parsed else { continue };
            records.push(ModelProbeRecord {
                run_id,
                position: row.get(8)?,
                host: row.get(2)?,
                base_url: row.get(3)?,
                vendor_hint: row.get(4)?,
                protocol: result.protocol,
                created_at: decode_ts(&row.get::<_, String>(5)?)?,
                result: slim_ledger_result(result),
            });
        }
        Ok(ModelRecordPage { records, total })
    }

    /// One run with every recorded per-model result. Pre-v11 runs fall back
    /// to the compact `summary_json` (no reply text, headers or probes).
    pub fn get_probe_run_detail(&self, id: &str) -> Result<Option<ProbeRunDetail>> {
        let conn = self.reader();
        let found: Option<(ProbeRunSummary, Option<String>)> = conn
            .query_row(
                &format!("SELECT {RUN_COLUMNS}, balance_json FROM probe_runs WHERE id = ?1"),
                params![id],
                |r| Ok((row_to_probe_run(r)?, r.get::<_, Option<String>>(26)?)),
            )
            .optional()?;
        let Some((run, balance_json)) = found else {
            return Ok(None);
        };

        let mut stmt = conn.prepare(
            "SELECT result_json FROM probe_run_models WHERE run_id = ?1 ORDER BY position",
        )?;
        let mut results = Vec::new();
        for raw in stmt.query_map(params![id], |r| r.get::<_, String>(0))? {
            let raw = raw?;
            match serde_json::from_str::<ProbeModelResult>(&raw) {
                Ok(result) => results.push(result),
                Err(e) => tracing::warn!(run = id, error = %e, "unreadable probe result row"),
            }
        }
        if results.is_empty() {
            results = legacy_results_from_summary(&run.summary_json);
        }
        let balance = balance_json
            .as_deref()
            .and_then(|raw| serde_json::from_str::<BalanceSnapshot>(raw).ok());

        Ok(Some(ProbeRunDetail {
            run,
            results,
            balance,
        }))
    }

    /// Persist a run and its per-model results atomically, then prune.
    pub fn insert_probe_run(&self, input: InsertProbeRunInput) -> Result<ProbeRunSummary> {
        let id = Uuid::new_v4().to_string();
        let now = Utc::now();
        let models_mismatch = input.results.iter().filter(|r| r.model_mismatch).count();
        let profile = input.profile.as_ref().and_then(wire_str);
        let active_capabilities =
            serde_json::to_string(&input.active_capabilities).unwrap_or_else(|_| "[]".into());
        let balance_json = input
            .balance
            .as_ref()
            .and_then(|b| serde_json::to_string(b).ok());

        let stored_api_key = input
            .api_key
            .as_ref()
            .map(|s| s.expose().trim().to_string())
            .filter(|s| !s.is_empty());
        let has_key = stored_api_key.is_some();
        let effective_key_masked = input
            .key_masked
            .or_else(|| stored_api_key.as_deref().map(crate::tester::mask_api_key));

        let mut conn = self.lock();
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT INTO probe_runs (
                id, preset_id, host, base_url, protocol, vendor_hint, api_key, key_masked,
                models_total, models_passed, models_failed, summary_json, created_at,
                profile, custom_prompt, language, concurrency, active_capabilities,
                raw_url_mode, started_at, duration_ms, cancelled, models_mismatch,
                pinned, balance_json, client_identity
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15,
                       ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, 0, ?24, ?25)",
            params![
                &id,
                &input.preset_id,
                &input.host,
                &input.base_url,
                input.protocol.as_wire_str(),
                &input.vendor_hint,
                &stored_api_key,
                &effective_key_masked,
                input.models_total as i64,
                input.models_passed as i64,
                input.models_failed as i64,
                &input.summary_json,
                encode_ts(now),
                &profile,
                &input.custom_prompt,
                &input.language,
                input.concurrency.map(|c| c as i64),
                &active_capabilities,
                input.raw_url_mode,
                input.started_at.map(encode_ts),
                input.duration_ms.map(|d| d.min(i64::MAX as u64) as i64),
                input.cancelled,
                models_mismatch as i64,
                &balance_json,
                &input.client_identity,
            ],
        )?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO probe_run_models (
                    run_id, position, model_id, status, model_mismatch, result_json
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            )?;
            for (position, result) in input.results.iter().enumerate() {
                let json =
                    serde_json::to_string(result).map_err(|e| Error::Other(anyhow::anyhow!(e)))?;
                stmt.execute(params![
                    &id,
                    position as i64,
                    &result.model_id,
                    wire_str(&result.status).unwrap_or_default(),
                    result.model_mismatch,
                    &json,
                ])?;
            }
        }
        prune_unpinned(&tx, MAX_UNPINNED_PROBE_RUNS)?;
        tx.commit()?;

        Ok(ProbeRunSummary {
            id,
            preset_id: input.preset_id,
            host: input.host,
            base_url: input.base_url,
            protocol: input.protocol,
            vendor_hint: input.vendor_hint,
            key_masked: effective_key_masked,
            has_key,
            models_total: input.models_total,
            models_passed: input.models_passed,
            models_failed: input.models_failed,
            summary_json: input.summary_json,
            created_at: now,
            profile: input.profile,
            custom_prompt: input.custom_prompt,
            language: input.language,
            concurrency: input.concurrency,
            active_capabilities: input.active_capabilities,
            raw_url_mode: input.raw_url_mode,
            started_at: input.started_at,
            duration_ms: input.duration_ms,
            cancelled: input.cancelled,
            models_mismatch,
            client_identity: input.client_identity,
            pinned: false,
            has_details: !input.results.is_empty(),
        })
    }

    /// Delete a probe run history record by ID. Returns `true` if removed.
    pub fn delete_probe_run(&self, id: &str) -> Result<bool> {
        let conn = self.lock();
        let affected = conn.execute("DELETE FROM probe_runs WHERE id = ?1", params![id])?;
        Ok(affected > 0)
    }

    /// Pin or unpin a run. Returns `true` if the run exists.
    pub fn set_probe_run_pinned(&self, id: &str, pinned: bool) -> Result<bool> {
        let conn = self.lock();
        let affected = conn.execute(
            "UPDATE probe_runs SET pinned = ?2 WHERE id = ?1",
            params![id, pinned],
        )?;
        Ok(affected > 0)
    }

    /// Resolve a recorded history run's plaintext secret by ID for Rust-side
    /// HTTP calls or clipboard report assembly. Never expose this across IPC.
    ///
    /// Returns `Err` if `id` does not exist, `Ok(None)` if the run has no saved
    /// key (e.g. keyless endpoint or pre-v14 legacy run), and `Ok(Some(_))`
    /// otherwise.
    pub fn get_probe_run_secret(&self, id: &str) -> Result<Option<SecretString>> {
        let conn = self.reader();
        let row: Option<Option<String>> = conn
            .query_row(
                "SELECT api_key FROM probe_runs WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        match row {
            None => Err(Error::Config(format!("probe history run `{id}` not found"))),
            Some(None) => Ok(None),
            Some(Some(raw)) if raw.trim().is_empty() => Ok(None),
            Some(Some(raw)) => Ok(Some(SecretString::new(raw))),
        }
    }

    /// [`Self::get_probe_run_secret`], bound to the history run's own host.
    ///
    /// Mirrors [`Self::get_endpoint_preset_secret_for`]: prevents any webview
    /// code from attaching a stored history run key to a request for a
    /// different host.
    pub fn get_probe_run_secret_for(
        &self,
        id: &str,
        target_base_url: &str,
    ) -> Result<Option<SecretString>> {
        let stored: Option<String> = self
            .reader()
            .query_row(
                "SELECT base_url FROM probe_runs WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(stored) = stored else {
            return Err(Error::Config(format!("probe history run `{id}` not found")));
        };
        let host = |url: &str| crate::tester::parser::extract_host(url.trim());
        match (host(&stored), host(target_base_url)) {
            (Some(a), Some(b)) if a.eq_ignore_ascii_case(&b) => {}
            _ => {
                return Err(Error::Config(
                    "the saved history run's key can only be sent to the run's own host; \
                     re-enter the key to test a different endpoint"
                        .into(),
                ));
            }
        }
        self.get_probe_run_secret(id)
    }

    /// Delete every run (pinned ones only when `include_pinned`). Returns the
    /// number of runs removed.
    pub fn clear_probe_runs(&self, include_pinned: bool) -> Result<usize> {
        let affected = {
            let conn = self.lock();
            if include_pinned {
                conn.execute("DELETE FROM probe_runs", [])?
            } else {
                conn.execute("DELETE FROM probe_runs WHERE pinned = 0", [])?
            }
        };
        if affected > 0 {
            self.checkpoint_truncate();
        }
        Ok(affected)
    }
}

fn prune_unpinned(conn: &rusqlite::Connection, keep: usize) -> Result<()> {
    conn.execute(
        "DELETE FROM probe_runs
         WHERE pinned = 0 AND id NOT IN (
             SELECT id FROM probe_runs WHERE pinned = 0
             ORDER BY created_at DESC, id DESC LIMIT ?1
         )",
        params![keep as i64],
    )?;
    Ok(())
}

fn escape_like(term: &str) -> String {
    let mut out = String::with_capacity(term.len());
    for c in term.chars() {
        if matches!(c, '%' | '_' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// The compact per-model shape written to `summary_json` since v10.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyModelSummary {
    model_id: String,
    protocol: ProtocolKind,
    status: ProbeModelStatus,
    #[serde(default)]
    ttft_ms: Option<u64>,
    #[serde(default)]
    total_ms: u64,
    #[serde(default)]
    tokens_per_sec: Option<f64>,
    #[serde(default)]
    model_mismatch: bool,
    #[serde(default)]
    returned_model: Option<String>,
    #[serde(default)]
    http_status: Option<u16>,
    #[serde(default)]
    error_category: Option<ProbeErrorCategory>,
}

#[derive(Deserialize)]
struct LegacySummaryDoc {
    #[serde(default)]
    models: Vec<String>,
    #[serde(default)]
    results: Vec<LegacyModelSummary>,
}

/// Runs per error category across all history, most frequent first.
fn collect_error_category_counts(conn: &rusqlite::Connection) -> Result<Vec<ErrorCategoryCount>> {
    let mut stmt = conn.prepare(
        "SELECT error_category AS c, COUNT(DISTINCT run_id)
         FROM probe_run_models INDEXED BY idx_probe_run_models_summary
         WHERE c IS NOT NULL
         GROUP BY c
         ORDER BY 2 DESC, 1 ASC",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?.max(0) as usize))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (raw, runs) = row?;
        if let Some(category) = from_wire_str::<ProbeErrorCategory>(&raw) {
            out.push(ErrorCategoryCount { category, runs });
        }
    }
    Ok(out)
}

fn collect_available_history_models(conn: &rusqlite::Connection) -> Result<Vec<String>> {
    let mut counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    {
        let mut stmt =
            conn.prepare("SELECT model_id, COUNT(*) FROM probe_run_models GROUP BY model_id")?;
        let rows = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?.max(0) as usize))
        })?;
        for row in rows {
            let (id, cnt) = row?;
            let trimmed = id.trim();
            if !trimmed.is_empty() {
                *counts.entry(trimmed.to_owned()).or_insert(0) += cnt;
            }
        }
    }
    {
        let mut legacy_stmt = conn.prepare(
            "SELECT summary_json FROM probe_runs
             WHERE NOT EXISTS (SELECT 1 FROM probe_run_models m WHERE m.run_id = probe_runs.id)
             LIMIT 200",
        )?;
        let rows = legacy_stmt.query_map([], |r| r.get::<_, String>(0))?;
        for raw in rows {
            if let Ok(doc) = serde_json::from_str::<LegacySummaryDoc>(&raw?) {
                if !doc.models.is_empty() {
                    for id in doc.models {
                        let trimmed = id.trim();
                        if !trimmed.is_empty() {
                            *counts.entry(trimmed.to_owned()).or_insert(0) += 1;
                        }
                    }
                } else {
                    for res in doc.results {
                        let trimmed = res.model_id.trim();
                        if !trimmed.is_empty() {
                            *counts.entry(trimmed.to_owned()).or_insert(0) += 1;
                        }
                    }
                }
            }
        }
    }
    let mut pairs: Vec<(String, usize)> = counts.into_iter().collect();
    pairs.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    pairs.truncate(300);
    Ok(pairs.into_iter().map(|(id, _)| id).collect())
}

fn legacy_results_from_summary(summary_json: &str) -> Vec<ProbeModelResult> {
    let Ok(doc) = serde_json::from_str::<LegacySummaryDoc>(summary_json) else {
        return Vec::new();
    };
    doc.results
        .into_iter()
        .map(ProbeModelResult::from)
        .collect()
}

impl From<LegacyModelSummary> for ProbeModelResult {
    fn from(m: LegacyModelSummary) -> Self {
        Self {
            model_id: m.model_id,
            protocol: m.protocol,
            status: m.status,
            ttft_ms: m.ttft_ms,
            total_ms: m.total_ms,
            output_tokens: None,
            input_tokens: None,
            cache_read_tokens: None,
            cache_creation_tokens: None,
            tokens_per_sec: m.tokens_per_sec,
            reply_preview: None,
            full_reply: None,
            returned_model: m.returned_model,
            model_mismatch: m.model_mismatch,
            repetition_warning: false,
            http_status: m.http_status,
            error_category: m.error_category,
            error_detail: None,
            suggested_protocol: None,
            retry_usage: None,
            active_probes: Vec::new(),
            response_headers: BTreeMap::new(),
            request_url: None,
            request_headers: BTreeMap::new(),
            request_body: None,
            response_body: None,
        }
    }
}

fn row_to_probe_run(row: &Row<'_>) -> rusqlite::Result<ProbeRunSummary> {
    let protocol_raw: String = row.get(4)?;
    let count = |i: usize| -> rusqlite::Result<usize> { Ok(row.get::<_, i64>(i)?.max(0) as usize) };
    let created_at: String = row.get(11)?;
    let profile_raw: Option<String> = row.get(12)?;
    let concurrency: Option<i64> = row.get(15)?;
    let caps_raw: String = row.get(16)?;
    let started_at: Option<String> = row.get(18)?;
    let duration_ms: Option<i64> = row.get(19)?;

    let conv = |e: Error| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    };

    let protocol = ProtocolKind::from_str(&protocol_raw)
        .map_err(Error::Config)
        .map_err(conv)?;

    Ok(ProbeRunSummary {
        id: row.get(0)?,
        preset_id: row.get(1)?,
        host: row.get(2)?,
        base_url: row.get(3)?,
        protocol,
        vendor_hint: row.get(5)?,
        key_masked: row.get(6)?,
        has_key: row.get(24)?,
        models_total: count(7)?,
        models_passed: count(8)?,
        models_failed: count(9)?,
        summary_json: row.get(10)?,
        created_at: decode_ts(&created_at).map_err(conv)?,
        profile: profile_raw.as_deref().and_then(from_wire_str),
        custom_prompt: row.get(13)?,
        language: row.get(14)?,
        concurrency: concurrency.map(|c| c.max(0) as usize),
        // Unknown capability names (from a newer build) are dropped, not fatal.
        active_capabilities: serde_json::from_str::<Vec<serde_json::Value>>(&caps_raw)
            .unwrap_or_default()
            .into_iter()
            .filter_map(|v| serde_json::from_value::<CapabilityKey>(v).ok())
            .collect(),
        raw_url_mode: row.get(17)?,
        started_at: started_at
            .as_deref()
            .map(decode_ts)
            .transpose()
            .map_err(conv)?,
        duration_ms: duration_ms.map(|d| d.max(0) as u64),
        cancelled: row.get(20)?,
        models_mismatch: count(21)?,
        client_identity: row.get(25)?,
        pinned: row.get(22)?,
        has_details: row.get(23)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tester::ActiveProbeOutcome;

    fn result(model: &str, passed: bool, returned: Option<&str>) -> ProbeModelResult {
        ProbeModelResult {
            model_id: model.into(),
            protocol: ProtocolKind::OpenAiChat,
            status: if passed {
                ProbeModelStatus::Passed
            } else {
                ProbeModelStatus::Failed
            },
            ttft_ms: Some(120),
            total_ms: 900,
            output_tokens: Some(20),
            input_tokens: Some(12),
            cache_read_tokens: None,
            cache_creation_tokens: None,
            tokens_per_sec: Some(25.0),
            reply_preview: Some("I am a model".into()),
            full_reply: Some("I am a model made by someone.".into()),
            returned_model: returned.map(str::to_owned),
            model_mismatch: returned.is_some_and(|r| r != model),
            repetition_warning: false,
            http_status: Some(if passed { 200 } else { 401 }),
            error_category: (!passed).then_some(ProbeErrorCategory::AuthInvalid),
            error_detail: (!passed).then(|| "invalid key".into()),
            suggested_protocol: None,
            retry_usage: None,
            active_probes: vec![ActiveProbeOutcome {
                capability: CapabilityKey::Tools,
                passed,
                latency_ms: 300,
                detail: None,
            }],
            response_headers: BTreeMap::from([("x-request-id".into(), "abc".into())]),
            request_url: Some("POST https://api.example.com/v1/chat/completions".into()),
            request_headers: BTreeMap::from([("content-type".into(), "application/json".into())]),
            request_body: Some(format!("{{\"model\":\"{model}\"}}")),
            response_body: Some(format!("{{\"id\":\"chatcmpl-1\",\"model\":\"{model}\"}}")),
        }
    }

    fn run_input(host: &str, results: Vec<ProbeModelResult>) -> InsertProbeRunInput {
        let passed = results
            .iter()
            .filter(|r| r.status == ProbeModelStatus::Passed)
            .count();
        InsertProbeRunInput {
            key_masked: Some("sk-abcd...wxyz".into()),
            models_total: results.len(),
            models_passed: passed,
            models_failed: results.len() - passed,
            profile: Some(ProbeProfile::Deep),
            custom_prompt: None,
            language: Some("zh-CN".into()),
            concurrency: Some(3),
            active_capabilities: vec![CapabilityKey::Tools, CapabilityKey::Vision],
            started_at: Some(Utc::now()),
            duration_ms: Some(1500),
            balance: Some(BalanceSnapshot {
                source: "newApi".into(),
                total_usd: Some(10.0),
                used_usd: Some(2.5),
                remaining_usd: Some(7.5),
                currency: "USD".into(),
                raw_text: None,
            }),
            results,
            ..InsertProbeRunInput::basic(
                host,
                format!("https://{host}/v1"),
                ProtocolKind::OpenAiChat,
            )
        }
    }

    #[test]
    fn model_records_ledger_slims_payloads_and_honours_filters() {
        let store = Store::open_in_memory().unwrap();
        store
            .insert_probe_run(run_input(
                "a.example.com",
                vec![
                    result("gpt-4o", true, None),
                    result("deepseek-chat", true, None),
                ],
            ))
            .unwrap();
        store
            .insert_probe_run(run_input(
                "b.example.com",
                vec![result("gpt-4o", false, None)],
            ))
            .unwrap();

        let all = store
            .query_model_records(&ProbeHistoryQuery::default())
            .unwrap();
        assert_eq!(all.total, 3);
        for record in &all.records {
            // Ledger rows carry telemetry + preview, never the exchange.
            assert!(record.result.response_body.is_none());
            assert!(record.result.request_body.is_none());
            assert!(record.result.request_url.is_none());
            assert!(record.result.response_headers.is_empty());
            assert_eq!(record.result.input_tokens, Some(12));
            assert!(record.result.reply_preview.is_some());
        }

        let by_model = store
            .query_model_records(&ProbeHistoryQuery {
                model: Some("gpt-4o".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(by_model.total, 2);
        assert!(by_model
            .records
            .iter()
            .all(|r| r.result.model_id == "gpt-4o"));

        let paged = store
            .query_model_records(&ProbeHistoryQuery {
                limit: Some(2),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(paged.total, 3);
        assert_eq!(paged.records.len(), 2);
    }

    #[test]
    fn history_pages_cross_the_500_row_boundary_in_both_views() {
        let store = Store::open_in_memory().unwrap();
        for i in 0..501 {
            store
                .insert_probe_run(run_input(
                    "page.example",
                    vec![result(&format!("model-{i}"), true, None)],
                ))
                .unwrap();
        }
        let mut ids = std::collections::HashSet::new();
        for offset in (0..=500).step_by(50) {
            let query = ProbeHistoryQuery {
                offset: Some(offset),
                limit: Some(50),
                ..Default::default()
            };
            let runs = store.query_probe_runs(&query).unwrap();
            let ledger = store.query_model_records(&query).unwrap();
            assert_eq!((runs.total, ledger.total), (501, 501));
            assert_eq!(runs.items.len(), (501 - offset).min(50));
            assert_eq!(ledger.records.len(), runs.items.len());
            for (run, record) in runs.items.iter().zip(ledger.records) {
                assert_eq!(run.id, record.run_id);
                assert!(ids.insert(record.run_id), "overlapping pages");
            }
        }
        assert_eq!(ids.len(), 501);
        assert_eq!(store.list_probe_runs(Some(8)).unwrap().len(), 8);
        assert_eq!(
            store.list_probe_runs(Some(999)).unwrap().len(),
            MAX_PAGE_SIZE
        );
    }

    #[test]
    fn ledger_merges_legacy_and_mixed_protocol_rows_before_paging() {
        let store = Store::open_in_memory().unwrap();
        let mut alternate = result("alternate", false, None);
        alternate.protocol = ProtocolKind::AnthropicMessages;
        let recent = store
            .insert_probe_run(run_input(
                "mixed.example",
                vec![result("chat", true, None), alternate],
            ))
            .unwrap();
        let old = store.insert_probe_run(InsertProbeRunInput {
            summary_json: serde_json::json!({"results": [
                {"modelId": "legacy", "protocol": "anthropicMessages", "status": "failed", "errorCategory": "authInvalid"},
                {"modelId": "second", "protocol": "openaiChat", "status": "passed"}
            ]}).to_string(),
            ..InsertProbeRunInput::basic("old.example", "https://old.example", ProtocolKind::OpenAiChat)
        }).unwrap();
        // Make chronology explicit, independent of timer precision or UUID ordering.
        store
            .lock()
            .execute(
                "UPDATE probe_runs SET created_at='2000-01-01T00:00:00.000000000Z' WHERE id=?",
                [&old.id],
            )
            .unwrap();
        let page = store
            .query_model_records(&ProbeHistoryQuery {
                offset: Some(1),
                limit: Some(2),
                search: Some("example".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(page.total, 4);
        assert_eq!(page.records[0].run_id, recent.id);
        assert_eq!(page.records[0].position, 1);
        assert_eq!(page.records[0].result.model_id, "alternate");
        assert_eq!(page.records[1].run_id, old.id);
        assert_eq!(page.records[1].position, 0);
        assert_eq!(page.records[1].result.model_id, "legacy");

        let mut query = ProbeHistoryQuery {
            protocol: Some(ProtocolKind::AnthropicMessages),
            error_category: Some(ProbeErrorCategory::AuthInvalid),
            ..Default::default()
        };
        let filtered = store.query_model_records(&query).unwrap();
        assert_eq!(filtered.total, 2);
        assert!(filtered
            .records
            .iter()
            .all(|r| r.protocol == ProtocolKind::AnthropicMessages));
        assert_eq!(store.query_probe_runs(&query).unwrap().total, 0);
        query.model = Some("legacy".into());
        query.offset = Some(1);
        let past_end = store.query_model_records(&query).unwrap();
        assert_eq!(past_end.total, 1);
        assert!(past_end.records.is_empty());
    }

    #[test]
    fn detail_round_trips_every_field() {
        let store = Store::open_in_memory().unwrap();
        let saved = store
            .insert_probe_run(run_input(
                "relay.example.com",
                vec![
                    result("gpt-4o", true, Some("gpt-4o-mini")),
                    result("claude-sonnet-4-5", false, None),
                ],
            ))
            .unwrap();
        assert_eq!(saved.models_mismatch, 1);
        assert!(saved.has_details);

        let detail = store.get_probe_run_detail(&saved.id).unwrap().unwrap();
        assert_eq!(detail.run, saved);
        assert_eq!(detail.results.len(), 2);
        assert_eq!(detail.results[0].model_id, "gpt-4o");
        assert_eq!(
            detail.results[0].returned_model.as_deref(),
            Some("gpt-4o-mini")
        );
        assert_eq!(
            detail.results[0].full_reply.as_deref(),
            Some("I am a model made by someone.")
        );
        assert_eq!(detail.results[0].active_probes.len(), 1);
        assert_eq!(
            detail.results[1].error_detail.as_deref(),
            Some("invalid key")
        );
        assert_eq!(detail.balance.unwrap().remaining_usd, Some(7.5));
        assert_eq!(detail.run.profile, Some(ProbeProfile::Deep));
        assert_eq!(
            detail.run.active_capabilities,
            vec![CapabilityKey::Tools, CapabilityKey::Vision]
        );
        assert!(store.get_probe_run_detail("missing").unwrap().is_none());
    }

    #[test]
    fn query_filters_and_totals() {
        let store = Store::open_in_memory().unwrap();
        let a = store
            .insert_probe_run(run_input(
                "a.example.com",
                vec![result("gpt-4o", true, Some("gpt-4o-mini"))],
            ))
            .unwrap();
        let b = store
            .insert_probe_run(run_input(
                "b.example.com",
                vec![
                    result("deepseek-chat", true, None),
                    result("x_y", false, None),
                ],
            ))
            .unwrap();

        let all = store
            .query_probe_runs(&ProbeHistoryQuery::default())
            .unwrap();
        assert_eq!(all.total, 2);
        assert_eq!(all.items[0].id, b.id, "newest first");
        assert_eq!(all.stats.models_total, 3);
        assert_eq!(all.stats.models_mismatch, 1);

        let by_model = store
            .query_probe_runs(&ProbeHistoryQuery {
                search: Some("DEEPSEEK".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(by_model.items.len(), 1);
        assert_eq!(by_model.items[0].id, b.id);

        // `_` is a literal, not a LIKE wildcard.
        let literal = store
            .query_probe_runs(&ProbeHistoryQuery {
                search: Some("x_y".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(literal.total, 1);

        let search = |term: &str| {
            store
                .query_probe_runs(&ProbeHistoryQuery {
                    search: Some(term.into()),
                    ..Default::default()
                })
                .unwrap()
        };
        // Terms are ANDed, in any order and across fields.
        assert_eq!(search("deepseek b.example").total, 1);
        assert_eq!(search("b.example deepseek").items[0].id, b.id);
        assert_eq!(search("deepseek a.example").total, 0);
        // `|` alternatives are ORed.
        assert_eq!(search("a.example|b.example").total, 2);
        // Returned model, error detail, error category and exact HTTP status.
        assert_eq!(search("gpt-4o-mini").items[0].id, a.id);
        assert_eq!(search("INVALID KEY").items[0].id, b.id);
        assert_eq!(search("authInvalid").items[0].id, b.id);
        assert_eq!(search("401").items[0].id, b.id);
        assert_eq!(search("40").total, 0, "status codes match exactly");

        let by_category = store
            .query_probe_runs(&ProbeHistoryQuery {
                error_category: Some(ProbeErrorCategory::AuthInvalid),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(by_category.total, 1);
        assert_eq!(by_category.items[0].id, b.id);
        assert_eq!(
            by_category.available_error_categories,
            vec![ErrorCategoryCount {
                category: ProbeErrorCategory::AuthInvalid,
                runs: 1
            }]
        );
        let none = store
            .query_probe_runs(&ProbeHistoryQuery {
                error_category: Some(ProbeErrorCategory::RateLimited),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(none.total, 0);

        // The ledger narrows to the failing model results themselves.
        let ledger = store
            .query_model_records(&ProbeHistoryQuery {
                error_category: Some(ProbeErrorCategory::AuthInvalid),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(ledger.total, 1);
        assert_eq!(ledger.records[0].result.model_id, "x_y");

        let mismatched = store
            .query_probe_runs(&ProbeHistoryQuery {
                outcome: ProbeHistoryOutcome::HasMismatch,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(mismatched.items[0].id, a.id);
        assert_eq!(mismatched.total, 1);

        let failed = store
            .query_probe_runs(&ProbeHistoryQuery {
                outcome: ProbeHistoryOutcome::HasFailed,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(failed.items[0].id, b.id);

        let passed = store
            .query_probe_runs(&ProbeHistoryQuery {
                outcome: ProbeHistoryOutcome::AllPassed,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(passed.items[0].id, a.id);

        let future = store
            .query_probe_runs(&ProbeHistoryQuery {
                since: Some(Utc::now() + chrono::Duration::hours(1)),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(future.total, 0);
        assert_eq!(future.stats, ProbeHistoryStats::default());

        let paged = store
            .query_probe_runs(&ProbeHistoryQuery {
                limit: Some(1),
                offset: Some(1),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(paged.total, 2);
        assert_eq!(paged.items.len(), 1);
        assert_eq!(paged.items[0].id, a.id);
        assert_eq!(
            all.available_models,
            vec!["deepseek-chat", "gpt-4o", "x_y"],
            "available_models collects distinct tested model IDs"
        );

        let exact_model = store
            .query_probe_runs(&ProbeHistoryQuery {
                model: Some("gpt-4o".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(exact_model.total, 1);
        assert_eq!(exact_model.items[0].id, a.id);
    }

    #[test]
    fn pinning_survives_clear_and_delete_cascades() {
        let store = Store::open_in_memory().unwrap();
        let keep = store
            .insert_probe_run(run_input("a.example.com", vec![result("m", true, None)]))
            .unwrap();
        let gone = store
            .insert_probe_run(run_input("b.example.com", vec![result("m", true, None)]))
            .unwrap();
        assert!(store.set_probe_run_pinned(&keep.id, true).unwrap());
        assert!(!store.set_probe_run_pinned("missing", true).unwrap());

        let pinned = store
            .query_probe_runs(&ProbeHistoryQuery {
                pinned_only: true,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(pinned.items.len(), 1);
        assert!(pinned.items[0].pinned);

        assert_eq!(store.clear_probe_runs(false).unwrap(), 1);
        assert!(store.get_probe_run_detail(&gone.id).unwrap().is_none());
        let orphans: i64 = store
            .lock()
            .query_row(
                "SELECT COUNT(*) FROM probe_run_models WHERE run_id = ?1",
                params![&gone.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(orphans, 0, "model rows must cascade with their run");

        assert!(store.delete_probe_run(&keep.id).unwrap());
        assert_eq!(store.list_probe_runs(None).unwrap().len(), 0);
    }

    #[test]
    fn retention_keeps_pinned_runs_and_the_newest_unpinned() {
        let store = Store::open_in_memory().unwrap();
        let pinned = store
            .insert_probe_run(run_input("pinned.example.com", vec![]))
            .unwrap();
        store.set_probe_run_pinned(&pinned.id, true).unwrap();
        for i in 0..5 {
            store
                .insert_probe_run(run_input(&format!("h{i}.example.com"), vec![]))
                .unwrap();
        }
        {
            let conn = store.lock();
            prune_unpinned(&conn, 2).unwrap();
        }
        let left = store.list_probe_runs(Some(50)).unwrap();
        let hosts: Vec<&str> = left.iter().map(|r| r.host.as_str()).collect();
        assert_eq!(left.len(), 3);
        assert!(hosts.contains(&"pinned.example.com"));
        assert!(hosts.contains(&"h4.example.com"));
        assert!(hosts.contains(&"h3.example.com"));
    }

    #[test]
    fn legacy_rows_fall_back_to_compact_summary() {
        let store = Store::open_in_memory().unwrap();
        let summary = serde_json::json!({
            "models": ["gpt-4o"],
            "results": [{
                "modelId": "gpt-4o", "protocol": "openaiChat", "status": "failed",
                "ttftMs": null, "totalMs": 50, "tokensPerSec": null,
                "httpStatus": 429, "errorCategory": "rateLimited"
            }]
        })
        .to_string();
        let saved = store
            .insert_probe_run(InsertProbeRunInput {
                models_total: 1,
                models_failed: 1,
                summary_json: summary,
                ..InsertProbeRunInput::basic(
                    "old.example.com",
                    "https://old.example.com",
                    ProtocolKind::OpenAiChat,
                )
            })
            .unwrap();
        assert!(!saved.has_details);
        let detail = store.get_probe_run_detail(&saved.id).unwrap().unwrap();
        assert_eq!(detail.results.len(), 1);
        assert_eq!(
            detail.results[0].error_category,
            Some(ProbeErrorCategory::RateLimited)
        );
        assert_eq!(detail.run.profile, None);
    }

    #[test]
    fn history_run_secret_persists_with_host_binding_and_never_leaks_in_summary() {
        let store = Store::open_in_memory().unwrap();
        let raw_key = "sk-f009historyTESTkey00000000000000000000b6bb";
        let mut input = run_input("tunnel.example.com", vec![result("qwen4", true, None)]);
        input.api_key = Some(SecretString::new(raw_key));
        input.key_masked = None; // should be auto-derived from api_key

        let saved = store.insert_probe_run(input).unwrap();
        assert!(saved.has_key);
        assert_eq!(saved.key_masked.as_deref(), Some("sk-f009...b6bb"));

        // Plaintext key must never appear in serialized summary or detail.
        let summary_json = serde_json::to_string(&saved).unwrap();
        assert!(!summary_json.contains(raw_key));
        let detail = store.get_probe_run_detail(&saved.id).unwrap().unwrap();
        assert!(detail.run.has_key);
        let detail_json = serde_json::to_string(&detail).unwrap();
        assert!(!detail_json.contains(raw_key));

        // Same host (any path / case) resolves secret; foreign hosts are rejected.
        assert_eq!(
            store
                .get_probe_run_secret_for(&saved.id, "https://TUNNEL.example.com/v1/chat")
                .unwrap()
                .unwrap()
                .expose(),
            raw_key
        );
        for foreign in [
            "https://evil.example.com/v1",
            "https://tunnel.example.com.evil.example/v1",
            "https://tunnel.example.com:8443/v1",
            "not a url",
        ] {
            assert!(
                store.get_probe_run_secret_for(&saved.id, foreign).is_err(),
                "{foreign} must not receive the history run's key"
            );
        }

        // Saving a preset from EndpointAuth::HistoryRun preserves key & enforces host binding.
        let preset_err = store.save_endpoint_preset(crate::store::SaveEndpointPresetInput {
            id: None,
            label: "Stolen".into(),
            base_url: "https://evil.example.com/v1".into(),
            raw_url_mode: false,
            protocol_hint: Some(ProtocolKind::OpenAiChat),
            vendor_hint: None,
            auth: crate::tester::EndpointAuth::HistoryRun {
                run_id: saved.id.clone(),
            },
        });
        assert!(preset_err.is_err());

        let preset = store
            .save_endpoint_preset(crate::store::SaveEndpointPresetInput {
                id: None,
                label: "Saved Tunnel".into(),
                base_url: "https://tunnel.example.com/v1".into(),
                raw_url_mode: false,
                protocol_hint: Some(ProtocolKind::OpenAiChat),
                vendor_hint: None,
                auth: crate::tester::EndpointAuth::HistoryRun {
                    run_id: saved.id.clone(),
                },
            })
            .unwrap();
        assert!(preset.has_key);
        assert_eq!(preset.key_masked.as_deref(), Some("sk-f009...b6bb"));
        assert_eq!(
            store
                .get_endpoint_preset_secret(&preset.id)
                .unwrap()
                .unwrap()
                .expose(),
            raw_key
        );
    }
}
