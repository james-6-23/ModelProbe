//! Managed desktop state: SQLite store, live settings, the Endpoint Lab HTTP
//! client, active run cancellation handles and the models.dev catalog.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};

use modelprobe_core::store::Store;
use modelprobe_core::tester::{build_tester_http_client, ModelsCatalogService};
use tokio::sync::watch;

use crate::settings::Settings;

pub struct Shared {
    pub data_dir: PathBuf,
    pub store: Store,
    settings: RwLock<Settings>,
    /// Serializes `settings_update` read-modify-save cycles so concurrent
    /// patches cannot lose updates.
    pub settings_lock: tokio::sync::Mutex<()>,
    /// Dedicated Endpoint Lab HTTP client (`CONTRACT.md` §3.4.4): no redirects,
    /// so a credential is never forwarded to a host the user did not name.
    pub tester_http: reqwest::Client,
    /// Plain client for fetching the public models.dev catalog.
    pub catalog_http: reqwest::Client,
    /// Active Endpoint Lab probe/chat cancellation handles keyed by `runId`.
    pub tester_runs: Mutex<HashMap<String, watch::Sender<bool>>>,
    /// Dynamic `models.dev` catalog with local disk cache + ETag refresh.
    pub models_catalog: Arc<ModelsCatalogService>,
}

impl Shared {
    pub fn new(data_dir: PathBuf, store: Store, settings: Settings) -> anyhow::Result<Self> {
        let tester_http = match build_tester_http_client() {
            Ok(client) => client,
            Err(err) => {
                tracing::warn!(
                    error = %err,
                    "failed to build dedicated tester HTTP client; falling back to no-redirect client"
                );
                reqwest::Client::builder()
                    .redirect(reqwest::redirect::Policy::none())
                    .build()?
            }
        };
        let catalog_http = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(10))
            .timeout(std::time::Duration::from_secs(60))
            .build()?;
        let models_catalog = Arc::new(ModelsCatalogService::load(&data_dir));
        Ok(Self {
            data_dir,
            store,
            settings: RwLock::new(settings),
            settings_lock: tokio::sync::Mutex::new(()),
            tester_http,
            catalog_http,
            tester_runs: Mutex::new(HashMap::new()),
            models_catalog,
        })
    }

    pub fn settings(&self) -> Settings {
        self.settings
            .read()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    pub fn set_settings(&self, next: Settings) {
        *self.settings.write().unwrap_or_else(|p| p.into_inner()) = next;
    }
}
