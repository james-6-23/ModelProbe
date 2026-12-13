//! SQLite persistence for Endpoint Lab presets and probe history.
//!
//! # Why the connection is a plain `Mutex`, not a pool or a writer task
//!
//! `rusqlite` is synchronous and this is a local tool for one person, with WAL
//! enabled and small rows. Callers in async contexts go through
//! `spawn_blocking`. SQLite serialises writers regardless, so a pool would buy
//! nothing.

mod probe_history;

pub use probe_history::{InsertProbeRunInput, MAX_UNPINNED_PROBE_RUNS};

use std::path::Path;
use std::str::FromStr;
use std::sync::{Arc, Mutex};

use chrono::{DateTime, SecondsFormat, Utc};
use rusqlite::{params, Connection, OptionalExtension, Row};
use uuid::Uuid;

use crate::tester::{
    mask_api_key, EndpointAuth, EndpointPresetSummary, ProtocolKind, SecretString,
};
use crate::{Error, Result};

/// Forward-only. To change the schema, append a new entry; never edit an
/// existing one, because it has already run on the owner's machine.
const MIGRATIONS: &[&str] = &[
    // v1 — Endpoint Lab presets and probe run history (`CONTRACT.md` §3.4).
    // Run-level parameters live on `probe_runs`; every model's full
    // `ProbeModelResult` (reply, returned model, active probes, sanitised
    // headers) is one `probe_run_models` row. `api_key` is stored inside the
    // owner-only (0600) database so history runs can be re-tested without
    // re-pasting the key; it is never returned over IPC.
    r#"
    CREATE TABLE endpoint_presets (
        id            TEXT PRIMARY KEY,
        label         TEXT NOT NULL,
        base_url      TEXT NOT NULL,
        raw_url_mode  INTEGER NOT NULL DEFAULT 0,
        protocol_hint TEXT,
        vendor_hint   TEXT,
        api_key       TEXT,
        key_masked    TEXT,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
    );

    CREATE TABLE probe_runs (
        id                  TEXT PRIMARY KEY,
        preset_id           TEXT,
        host                TEXT NOT NULL,
        base_url            TEXT NOT NULL,
        protocol            TEXT NOT NULL,
        vendor_hint         TEXT,
        key_masked          TEXT,
        models_total        INTEGER NOT NULL,
        models_passed       INTEGER NOT NULL,
        models_failed       INTEGER NOT NULL,
        summary_json        TEXT NOT NULL,
        created_at          TEXT NOT NULL,
        profile             TEXT,
        custom_prompt       TEXT,
        language            TEXT,
        concurrency         INTEGER,
        active_capabilities TEXT NOT NULL DEFAULT '[]',
        raw_url_mode        INTEGER NOT NULL DEFAULT 0,
        started_at          TEXT,
        duration_ms         INTEGER,
        cancelled           INTEGER NOT NULL DEFAULT 0,
        models_mismatch     INTEGER NOT NULL DEFAULT 0,
        pinned              INTEGER NOT NULL DEFAULT 0,
        balance_json        TEXT,
        api_key             TEXT
    );

    CREATE TABLE probe_run_models (
        run_id         TEXT NOT NULL REFERENCES probe_runs (id) ON DELETE CASCADE,
        position       INTEGER NOT NULL,
        model_id       TEXT NOT NULL,
        status         TEXT NOT NULL,
        model_mismatch INTEGER NOT NULL DEFAULT 0,
        result_json    TEXT NOT NULL,
        PRIMARY KEY (run_id, position)
    );

    CREATE INDEX idx_endpoint_presets_updated ON endpoint_presets (updated_at DESC, id DESC);
    CREATE INDEX idx_probe_runs_created ON probe_runs (created_at DESC, id DESC);
    CREATE INDEX idx_probe_runs_pinned_created ON probe_runs (pinned, created_at DESC, id DESC);
    CREATE INDEX idx_probe_run_models_model ON probe_run_models (model_id);
    "#,
    // v2 — per-run wire-client identity (the "spoofed client" option). Records
    // the `User-Agent` a run presented (e.g. `claude-cli/…` for CLI-whitelist
    // relays) so history re-tests reproduce the run faithfully. NULL = the
    // transparent `ModelProbe/<version>` default.
    r#"
    ALTER TABLE probe_runs ADD COLUMN client_identity TEXT;
    "#,
    // v3 — a covering index for history. Virtual columns leave large exchange
    // rows untouched, and an older writer still populates the index. Guard
    // malformed legacy JSON so one unreadable result cannot prevent startup.
    r#"
    ALTER TABLE probe_run_models ADD COLUMN result_protocol TEXT AS
        (CASE WHEN json_valid(result_json) THEN json_extract(result_json, '$.protocol') END);
    ALTER TABLE probe_run_models ADD COLUMN error_category TEXT AS
        (CASE WHEN json_valid(result_json) THEN json_extract(result_json, '$.errorCategory') END);
    ALTER TABLE probe_run_models ADD COLUMN error_detail TEXT AS
        (CASE WHEN json_valid(result_json) THEN json_extract(result_json, '$.errorDetail') END);
    ALTER TABLE probe_run_models ADD COLUMN returned_model TEXT AS
        (CASE WHEN json_valid(result_json) THEN json_extract(result_json, '$.returnedModel') END);
    ALTER TABLE probe_run_models ADD COLUMN http_status TEXT AS
        (CASE WHEN json_valid(result_json) THEN json_extract(result_json, '$.httpStatus') END);
    CREATE INDEX idx_probe_run_models_summary ON probe_run_models
        (run_id, position, result_protocol, model_id, error_category, error_detail, returned_model, http_status);
    "#,
];

/// Create the database file as 0600 *before* SQLite opens it, so there is no
/// window in which a fresh database full of secrets is world-readable.
#[cfg(unix)]
fn precreate_private(path: &Path) {
    use std::os::unix::fs::OpenOptionsExt;
    let _ = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(path);
}

#[cfg(not(unix))]
fn precreate_private(_path: &Path) {}

/// 0600 on the database and the WAL/SHM sidecars that exist right now.
#[cfg(unix)]
fn harden_db_files(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let mut targets = vec![path.to_path_buf()];
    for suffix in ["-wal", "-shm"] {
        let mut sidecar = path.as_os_str().to_owned();
        sidecar.push(suffix);
        targets.push(sidecar.into());
    }
    for target in targets {
        if target.exists() {
            let _ = std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o600));
        }
    }
}

#[cfg(not(unix))]
fn harden_db_files(_path: &Path) {}

#[derive(Clone)]
pub struct Store {
    /// Every write in the system. Serialised by the mutex; see
    /// `from_connections` for why writes and reads use separate
    /// connections.
    conn: Arc<Mutex<Connection>>,
    /// A second, read-only connection for history queries. WAL lets it read
    /// while the writer commits, so browsing history never stalls a save.
    read: Arc<Mutex<Connection>>,
}

impl Store {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        if let Some(dir) = path.as_ref().parent() {
            if !dir.as_os_str().is_empty() {
                std::fs::create_dir_all(dir).map_err(|e| {
                    Error::Config(format!("could not create the data directory: {e}"))
                })?;
            }
        }
        precreate_private(path.as_ref());
        let write = Connection::open(path.as_ref())?;
        let read = Connection::open(path.as_ref())?;
        let store = Self::from_connections(write, read)?;
        store.compact_on_open();
        // The DB holds plaintext keys, and so do its WAL/SHM sidecars (which
        // SQLite creates with the process umask, typically 0644).
        harden_db_files(path.as_ref());
        Ok(store)
    }

    /// A private database that vanishes with the `Store`. Used by the tests.
    ///
    /// A shared-cache URI rather than `open_in_memory`: the read connection
    /// must see the same database as the writer, and plain in-memory
    /// databases are per-connection.
    pub fn open_in_memory() -> Result<Self> {
        let name = format!(
            "file:modelprobe-mem-{}?mode=memory&cache=shared",
            uuid::Uuid::new_v4()
        );
        let write = Connection::open_with_flags(&name, rusqlite::OpenFlags::default())?;
        let read = Connection::open_with_flags(&name, rusqlite::OpenFlags::default())?;
        Self::from_connections(write, read)
    }

    fn from_connections(write: Connection, read: Connection) -> Result<Self> {
        // WAL lets a reader run while a writer commits. With the read
        // connection on the other side of its own mutex, a long aggregate
        // no longer holds the writer's lock for its whole duration.
        write.pragma_update(None, "journal_mode", "WAL")?;
        // In WAL mode NORMAL is still crash-safe for the database (a power cut
        // can lose only the last commits, never corrupt).
        write.pragma_update(None, "synchronous", "NORMAL")?;
        // Checkpoint automatically around ~1 MB (256 * 4 KB pages) instead of
        // letting the WAL grow to multi-megabyte sizes for small history sets,
        // and bound per-connection page cache memory to 1 MB.
        let _ = write.pragma_update(None, "wal_autocheckpoint", 256);
        let _ = write.pragma_update(None, "cache_size", -1024);
        let _ = read.pragma_update(None, "cache_size", -1024);
        // SQLite requires foreign_keys = OFF outside a transaction for a
        // migration that rebuilds a referenced table. `migrate()` runs
        // `PRAGMA foreign_key_check` before committing, and we enable
        // `foreign_keys = ON` immediately afterwards.
        write.pragma_update(None, "foreign_keys", false)?;
        // Rather than failing instantly on a locked database.
        write.busy_timeout(std::time::Duration::from_secs(5))?;
        read.busy_timeout(std::time::Duration::from_secs(5))?;
        migrate(&write)?;
        write.pragma_update(None, "foreign_keys", true)?;
        // Enforce read-only at the SQLite engine level on the reader connection.
        read.pragma_update(None, "query_only", true)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(write)),
            read: Arc::new(Mutex::new(read)),
        })
    }

    /// A poisoned mutex means another thread panicked mid-write. The connection
    /// itself is still usable and the alternative is refusing to serve, so we
    /// take the guard and carry on.
    fn lock(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The read-only connection for long aggregate queries. Same poisoning
    /// policy as [`Self::lock`].
    fn reader(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.read.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Reclaims fragmented freelist pages on startup (when >50% of pages are
    /// free) and truncates any lingering multi-megabyte `-wal` sidecar back to 0.
    fn compact_on_open(&self) {
        let write = self.lock();
        let _read = self.reader();
        let _ = write.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        let page_count: i64 = write
            .query_row("PRAGMA page_count", [], |r| r.get(0))
            .unwrap_or(0);
        let freelist_count: i64 = write
            .query_row("PRAGMA freelist_count", [], |r| r.get(0))
            .unwrap_or(0);
        if freelist_count >= 64 && freelist_count * 2 >= page_count {
            let _ = write.execute_batch("VACUUM; PRAGMA wal_checkpoint(TRUNCATE);");
        }
    }

    /// Flushes and truncates the SQLite WAL file and runs lightweight query
    /// planner maintenance. Safe to call after bulk deletes or on app exit.
    pub fn checkpoint_truncate(&self) {
        let write = self.lock();
        let _read = self.reader();
        let _ = write.execute_batch("PRAGMA optimize; PRAGMA wal_checkpoint(TRUNCATE);");
    }

    // -----------------------------------------------------------------------
    // Endpoint Lab presets & probe run history (Migration v10)
    // -----------------------------------------------------------------------

    /// List all saved Endpoint Lab presets, newest updated first.
    /// Never returns plaintext `api_key` — only `key_masked` and `has_key`.
    pub fn list_endpoint_presets(&self) -> Result<Vec<EndpointPresetSummary>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            "SELECT id, label, base_url, raw_url_mode, protocol_hint, vendor_hint,
                    api_key, key_masked, created_at, updated_at
             FROM endpoint_presets
             ORDER BY updated_at DESC, id DESC",
        )?;
        let rows = stmt.query_map([], row_to_endpoint_preset)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// Create or update an Endpoint Lab preset (`CONTRACT.md` §3.4.2 rule 3).
    ///
    /// - Updating (`id: Some(...)`) with `EndpointAuth::Preset` preserves the
    ///   already-stored secret without overwriting it.
    /// - `EndpointAuth::Ephemeral { api_key }` replaces the stored secret.
    /// - `EndpointAuth::None` clears the stored secret (`has_key = false`).
    pub fn save_endpoint_preset(
        &self,
        input: SaveEndpointPresetInput,
    ) -> Result<EndpointPresetSummary> {
        let label = input.label.trim().to_string();
        if label.is_empty() {
            return Err(Error::Config("preset label cannot be empty".into()));
        }
        let base_url = input.base_url.trim().to_string();
        if base_url.is_empty() {
            return Err(Error::Config("preset base_url cannot be empty".into()));
        }

        let conn = self.lock();
        let now = Utc::now();
        let now_str = encode_ts(now);
        let proto_str = input.protocol_hint.map(|p| p.as_wire_str().to_string());
        let vendor = input
            .vendor_hint
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty());

        if let Some(existing_id) = input.id.filter(|s| !s.trim().is_empty()) {
            let existing: Option<(Option<String>, Option<String>, String)> = conn
                .query_row(
                    "SELECT api_key, key_masked, created_at FROM endpoint_presets WHERE id = ?1",
                    params![&existing_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;

            let (api_key, key_masked, created_at_str) = match existing {
                Some((old_key, old_masked, old_created)) => {
                    let (new_key, new_masked) = match input.auth {
                        EndpointAuth::Preset { preset_id } => {
                            if preset_id == existing_id {
                                (old_key, old_masked)
                            } else {
                                let looked_up: Option<(Option<String>, Option<String>)> = conn
                                    .query_row(
                                        "SELECT api_key, key_masked FROM endpoint_presets WHERE id = ?1",
                                        params![&preset_id],
                                        |r| Ok((r.get(0)?, r.get(1)?)),
                                    )
                                    .optional()?;
                                looked_up.ok_or_else(|| {
                                    Error::Config(format!(
                                        "endpoint preset `{preset_id}` not found"
                                    ))
                                })?
                            }
                        }
                        EndpointAuth::HistoryRun { run_id } => {
                            resolve_history_run_key_for_host(&conn, &run_id, &base_url)?
                        }
                        EndpointAuth::Ephemeral { api_key } => {
                            let trimmed = api_key.trim();
                            if trimmed.is_empty() {
                                (None, None)
                            } else {
                                (Some(trimmed.to_string()), Some(mask_api_key(trimmed)))
                            }
                        }
                        EndpointAuth::None => (None, None),
                    };
                    (new_key, new_masked, old_created)
                }
                None => {
                    let (new_key, new_masked) =
                        resolve_new_preset_key(&conn, input.auth, &base_url)?;
                    (new_key, new_masked, now_str.clone())
                }
            };

            conn.execute(
                "INSERT INTO endpoint_presets (
                    id, label, base_url, raw_url_mode, protocol_hint, vendor_hint,
                    api_key, key_masked, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(id) DO UPDATE SET
                    label = excluded.label,
                    base_url = excluded.base_url,
                    raw_url_mode = excluded.raw_url_mode,
                    protocol_hint = excluded.protocol_hint,
                    vendor_hint = excluded.vendor_hint,
                    api_key = excluded.api_key,
                    key_masked = excluded.key_masked,
                    updated_at = excluded.updated_at",
                params![
                    &existing_id,
                    &label,
                    &base_url,
                    i64::from(input.raw_url_mode),
                    &proto_str,
                    &vendor,
                    &api_key,
                    &key_masked,
                    &created_at_str,
                    &now_str,
                ],
            )?;

            let has_key = api_key.as_deref().is_some_and(|k| !k.is_empty());
            return Ok(EndpointPresetSummary {
                id: existing_id,
                label,
                base_url,
                raw_url_mode: input.raw_url_mode,
                protocol_hint: input.protocol_hint,
                vendor_hint: vendor,
                key_masked,
                has_key,
                created_at: decode_ts(&created_at_str)?,
                updated_at: now,
            });
        }

        let id = Uuid::new_v4().to_string();
        let (api_key, key_masked) = resolve_new_preset_key(&conn, input.auth, &base_url)?;
        conn.execute(
            "INSERT INTO endpoint_presets (
                id, label, base_url, raw_url_mode, protocol_hint, vendor_hint,
                api_key, key_masked, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                &id,
                &label,
                &base_url,
                i64::from(input.raw_url_mode),
                &proto_str,
                &vendor,
                &api_key,
                &key_masked,
                &now_str,
                &now_str,
            ],
        )?;

        let has_key = api_key.as_deref().is_some_and(|k| !k.is_empty());
        Ok(EndpointPresetSummary {
            id,
            label,
            base_url,
            raw_url_mode: input.raw_url_mode,
            protocol_hint: input.protocol_hint,
            vendor_hint: vendor,
            key_masked,
            has_key,
            created_at: now,
            updated_at: now,
        })
    }

    /// Delete an Endpoint Lab preset by ID. Returns `true` if a row was removed.
    pub fn delete_endpoint_preset(&self, id: &str) -> Result<bool> {
        let conn = self.lock();
        let affected = conn.execute("DELETE FROM endpoint_presets WHERE id = ?1", params![id])?;
        Ok(affected > 0)
    }

    /// Resolve a saved preset's plaintext secret by ID for Rust-side HTTP calls
    /// or clipboard report assembly. Never expose this across IPC.
    ///
    /// Returns `Err` if `id` does not exist, `Ok(None)` if the preset has no key,
    /// and `Ok(Some(SecretString))` if a key is stored.
    pub fn get_endpoint_preset_secret(&self, id: &str) -> Result<Option<SecretString>> {
        let conn = self.reader();
        let row: Option<Option<String>> = conn
            .query_row(
                "SELECT api_key FROM endpoint_presets WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        match row {
            None => Err(Error::Config(format!("endpoint preset `{id}` not found"))),
            Some(None) => Ok(None),
            Some(Some(raw)) if raw.trim().is_empty() => Ok(None),
            Some(Some(raw)) => Ok(Some(SecretString::new(raw))),
        }
    }

    /// [`Self::get_endpoint_preset_secret`], bound to the preset's own host.
    ///
    /// The renderer supplies `target_base_url` separately from the preset id;
    /// without this check any webview code could ask Rust to attach a stored
    /// key to a request for an arbitrary host. The path may differ (switching
    /// between `/v1` and raw mode is normal), the host and port may not.
    pub fn get_endpoint_preset_secret_for(
        &self,
        id: &str,
        target_base_url: &str,
    ) -> Result<Option<SecretString>> {
        let stored: Option<String> = self
            .reader()
            .query_row(
                "SELECT base_url FROM endpoint_presets WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(stored) = stored else {
            return Err(Error::Config(format!("endpoint preset `{id}` not found")));
        };
        let host = |url: &str| crate::tester::parser::extract_host(url.trim());
        match (host(&stored), host(target_base_url)) {
            (Some(a), Some(b)) if a.eq_ignore_ascii_case(&b) => {}
            _ => {
                return Err(Error::Config(
                    "the saved preset's key can only be sent to the preset's own host; \
                     re-enter the key to test a different endpoint"
                        .into(),
                ))
            }
        }
        self.get_endpoint_preset_secret(id)
    }
}

#[derive(Debug, Clone)]
pub struct SaveEndpointPresetInput {
    pub id: Option<String>,
    pub label: String,
    pub base_url: String,
    pub raw_url_mode: bool,
    pub protocol_hint: Option<ProtocolKind>,
    pub vendor_hint: Option<String>,
    pub auth: EndpointAuth,
}

fn resolve_history_run_key_for_host(
    conn: &Connection,
    run_id: &str,
    target_base_url: &str,
) -> Result<(Option<String>, Option<String>)> {
    let row: Option<(String, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT base_url, api_key, key_masked FROM probe_runs WHERE id = ?1",
            params![run_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((stored_base_url, api_key, key_masked)) = row else {
        return Err(Error::Config(format!(
            "probe history run `{run_id}` not found"
        )));
    };
    let host = |url: &str| crate::tester::parser::extract_host(url.trim());
    match (host(&stored_base_url), host(target_base_url)) {
        (Some(a), Some(b)) if a.eq_ignore_ascii_case(&b) => {}
        _ => {
            return Err(Error::Config(
                "the saved history run's key can only be sent to the run's own host; \
                 re-enter the key to test a different endpoint"
                    .into(),
            ));
        }
    }
    let trimmed = api_key.as_deref().map(str::trim).filter(|k| !k.is_empty());
    match trimmed {
        Some(raw) => {
            let masked = key_masked
                .filter(|m| !m.trim().is_empty())
                .unwrap_or_else(|| mask_api_key(raw));
            Ok((Some(raw.to_string()), Some(masked)))
        }
        None => Ok((None, None)),
    }
}

fn resolve_new_preset_key(
    conn: &Connection,
    auth: EndpointAuth,
    target_base_url: &str,
) -> Result<(Option<String>, Option<String>)> {
    match auth {
        EndpointAuth::Ephemeral { api_key } => {
            let trimmed = api_key.trim();
            if trimmed.is_empty() {
                Ok((None, None))
            } else {
                Ok((Some(trimmed.to_string()), Some(mask_api_key(trimmed))))
            }
        }
        EndpointAuth::Preset { preset_id } => {
            let looked_up: Option<(Option<String>, Option<String>)> = conn
                .query_row(
                    "SELECT api_key, key_masked FROM endpoint_presets WHERE id = ?1",
                    params![&preset_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            looked_up
                .ok_or_else(|| Error::Config(format!("endpoint preset `{preset_id}` not found")))
        }
        EndpointAuth::HistoryRun { run_id } => {
            resolve_history_run_key_for_host(conn, &run_id, target_base_url)
        }
        EndpointAuth::None => Ok((None, None)),
    }
}

fn row_to_endpoint_preset(row: &Row<'_>) -> rusqlite::Result<EndpointPresetSummary> {
    let raw_url_mode: i64 = row.get(3)?;
    let protocol_hint_raw: Option<String> = row.get(4)?;
    let api_key: Option<String> = row.get(6)?;
    let key_masked: Option<String> = row.get(7)?;
    let created_at: String = row.get(8)?;
    let updated_at: String = row.get(9)?;

    let conv = |e: Error| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    };

    let protocol_hint = protocol_hint_raw
        .as_deref()
        .map(|s| ProtocolKind::from_str(s).map_err(Error::Config))
        .transpose()
        .map_err(conv)?;

    let has_key = api_key.as_deref().is_some_and(|k| !k.is_empty());
    let effective_masked = key_masked.or_else(|| {
        api_key
            .as_deref()
            .filter(|k| !k.is_empty())
            .map(mask_api_key)
    });

    Ok(EndpointPresetSummary {
        id: row.get(0)?,
        label: row.get(1)?,
        base_url: row.get(2)?,
        raw_url_mode: raw_url_mode != 0,
        protocol_hint,
        vendor_hint: row.get(5)?,
        key_masked: effective_masked,
        has_key,
        created_at: decode_ts(&created_at).map_err(conv)?,
        updated_at: decode_ts(&updated_at).map_err(conv)?,
    })
}

fn migrate(conn: &Connection) -> Result<()> {
    let applied: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(applied as usize) {
        // One transaction per migration, version bump included. Several
        // migrations are multi-statement; a crash between two `ALTER TABLE`s
        // used to leave a half-applied schema that the re-run then failed on
        // ("duplicate column"), so the app could never start again.
        // `user_version` is transactional in SQLite.
        conn.execute_batch("BEGIN IMMEDIATE")?;
        let applied = conn
            .execute_batch(sql)
            .and_then(|()| {
                let mut stmt = conn.prepare("PRAGMA foreign_key_check")?;
                let mut rows = stmt.query([])?;
                if rows.next()?.is_some() {
                    return Err(rusqlite::Error::SqliteFailure(
                        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
                        Some("foreign key check failed after migration".into()),
                    ));
                }
                Ok(())
            })
            // `pragma_update` will not accept a bound parameter here, and `i`
            // is a loop index over a const array, so this is not injectable.
            .and_then(|()| conn.pragma_update(None, "user_version", (i + 1) as i64));
        match applied {
            Ok(()) => conn.execute_batch("COMMIT")?,
            Err(e) => {
                let _ = conn.execute_batch("ROLLBACK");
                return Err(e.into());
            }
        }
    }
    Ok(())
}

/// Fixed-width RFC3339 with nanosecond precision and a `Z` suffix.
///
/// The width matters: history pages by comparing these as **strings**, so
/// lexicographic order has to equal chronological order. Chrono's default
/// `to_rfc3339` trims trailing zeros from the fraction, which breaks that.
/// Anything that writes a timestamp into the database must come through here.
pub(crate) fn encode_ts(ts: DateTime<Utc>) -> String {
    ts.to_rfc3339_opts(SecondsFormat::Nanos, true)
}

pub(crate) fn decode_ts(raw: &str) -> Result<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(raw)
        .map(|t| t.with_timezone(&Utc))
        .map_err(|e| Error::Config(format!("corrupt timestamp {raw:?} in the database: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn the_database_and_its_sidecars_are_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempdir();
        let path = dir.join("modelprobe.sqlite");
        let store = Store::open(&path).unwrap();
        store
            .insert_probe_run(crate::store::InsertProbeRunInput {
                api_key: Some(SecretString::new("sk-secret-1234567890")),
                ..crate::store::InsertProbeRunInput::basic(
                    "relay.example.com",
                    "https://relay.example.com/v1",
                    ProtocolKind::OpenAiChat,
                )
            })
            .unwrap();
        drop(store);
        Store::open(&path).unwrap();
        for name in [
            "modelprobe.sqlite",
            "modelprobe.sqlite-wal",
            "modelprobe.sqlite-shm",
        ] {
            let p = dir.join(name);
            if p.exists() {
                let mode = std::fs::metadata(&p).unwrap().permissions().mode() & 0o777;
                assert_eq!(mode, 0o600, "{name} is {mode:o}");
            }
        }
    }

    #[test]
    fn a_preset_key_is_only_released_for_its_own_host() {
        let store = Store::open_in_memory().unwrap();
        let saved = store
            .save_endpoint_preset(crate::store::SaveEndpointPresetInput {
                id: None,
                label: "relay".into(),
                base_url: "https://relay.example.com/v1".into(),
                raw_url_mode: false,
                protocol_hint: None,
                vendor_hint: None,
                auth: crate::tester::EndpointAuth::Ephemeral {
                    api_key: "sk-preset-secret-123456".into(),
                },
            })
            .unwrap();
        let id = saved.id;
        assert!(store
            .get_endpoint_preset_secret_for(&id, "https://relay.example.com")
            .unwrap()
            .is_some());
        assert!(store
            .get_endpoint_preset_secret_for(&id, "https://RELAY.example.com/v1/chat")
            .unwrap()
            .is_some());
        for foreign in [
            "https://evil.example/v1",
            "https://relay.example.com.evil.example/v1",
            "https://relay.example.com:8443/v1",
            "not a url",
        ] {
            assert!(
                store.get_endpoint_preset_secret_for(&id, foreign).is_err(),
                "{foreign} must not receive the preset key"
            );
        }
    }

    #[test]
    fn history_index_upgrades_v2_without_rewriting_or_rejecting_old_rows() {
        let dir = tempdir();
        let path = dir.join("upgrade.sqlite");
        let conn = Connection::open(&path).unwrap();
        for migration in &MIGRATIONS[..2] {
            conn.execute_batch(migration).unwrap();
        }
        conn.execute_batch(
            r#"PRAGMA user_version=2;
            INSERT INTO probe_runs (id,host,base_url,protocol,models_total,models_passed,models_failed,summary_json,created_at)
            VALUES ('old','old.example','https://old.example','openaiChat',2,0,2,'{}','2025-01-01T00:00:00.000000000Z'),
                   ('bad','bad.example','https://bad.example','openaiChat',0,0,0,'broken','2025-01-02T00:00:00.000000000Z');
            INSERT INTO probe_run_models(run_id,position,model_id,status,result_json)
            VALUES ('old',0,'a','failed','{"modelId":"a","status":"failed","protocol":"openaiResponses","totalMs":1,"modelMismatch":false,"repetitionWarning":false,"activeProbes":[],"responseHeaders":{},"httpStatus":429,"errorCategory":"rateLimited","errorDetail":"quota reached","returnedModel":"remote-test"}'),
                   ('old',1,'b','failed','incomplete');"#,
        ).unwrap();
        drop(conn);

        let store = Store::open(&path).unwrap();
        let query = crate::tester::ProbeHistoryQuery {
            search: Some("429 remote-test quota rateLimited".into()),
            ..Default::default()
        };
        let runs = store.query_probe_runs(&query).unwrap();
        assert_eq!(runs.total, 1);
        assert_eq!(runs.available_error_categories[0].runs, 1);
        let ledger = store.query_model_records(&Default::default()).unwrap();
        assert_eq!(ledger.total, 1);
        assert_eq!(ledger.records[0].protocol, ProtocolKind::OpenAiResponses);
        let raw: String = store
            .reader()
            .query_row(
                "SELECT result_json FROM probe_run_models WHERE run_id='old' AND position=1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(raw, "incomplete");
    }

    #[test]
    fn migrations_are_idempotent_across_reopens() {
        let dir = tempdir();
        let path = dir.join("modelprobe.sqlite");
        for _ in 0..3 {
            Store::open(&path).expect("reopen must be a no-op");
        }
        let conn = Connection::open(&path).unwrap();
        let v: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(v, MIGRATIONS.len() as i64);
    }

    #[test]
    fn timestamps_sort_lexicographically() {
        // The property the history cursor depends on. A default `to_rfc3339`
        // would emit ".1Z" and ".01Z", which compare the wrong way round.
        let a = encode_ts(DateTime::from_timestamp(1, 100_000_000).unwrap());
        let b = encode_ts(DateTime::from_timestamp(1, 10_000_000).unwrap());
        assert!(b < a, "{b} should sort before {a}");
        assert_eq!(a.len(), b.len(), "widths must match: {a} vs {b}");
    }

    #[test]
    fn timestamps_round_trip() {
        let now = Utc::now();
        assert_eq!(decode_ts(&encode_ts(now)).unwrap(), now);
    }

    #[test]
    fn wal_checkpoint_and_open_compaction_reclaim_disk_space() {
        let dir = tempdir();
        let db_path = dir.join("modelprobe.sqlite");
        let wal_path = dir.join("modelprobe.sqlite-wal");

        let big_label = "x".repeat(16_384);
        {
            let store = Store::open(&db_path).unwrap();
            for i in 0..30 {
                store
                    .save_endpoint_preset(SaveEndpointPresetInput {
                        id: None,
                        label: format!("preset-{i}-{big_label}"),
                        base_url: "https://relay.example.com/v1".into(),
                        raw_url_mode: false,
                        protocol_hint: None,
                        vendor_hint: None,
                        auth: EndpointAuth::None,
                    })
                    .unwrap();
            }
            for p in store.list_endpoint_presets().unwrap() {
                store.delete_endpoint_preset(&p.id).unwrap();
            }
            store.checkpoint_truncate();
            let wal_len = std::fs::metadata(&wal_path).map(|m| m.len()).unwrap_or(0);
            assert_eq!(
                wal_len, 0,
                "checkpoint_truncate must truncate -wal to 0 bytes"
            );
        }

        // Re-opening compacts >50% freelist pages via VACUUM.
        let size_before = std::fs::metadata(&db_path).unwrap().len();
        let _reopened = Store::open(&db_path).unwrap();
        let size_after = std::fs::metadata(&db_path).unwrap().len();
        assert!(
            size_after < size_before,
            "expected compacted sqlite file ({size_after} < {size_before})"
        );
    }

    pub(crate) fn tempdir() -> std::path::PathBuf {
        let p = std::env::temp_dir().join(format!("modelprobe-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&p).unwrap();
        p
    }
}
