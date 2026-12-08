//! Managed desktop state: SQLite store, live settings, the Endpoint Lab HTTP
//! client, active run cancellation handles and the models.dev catalog.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};

use modelprobe_core::store::Store;
use modelprobe_core::tester::{
    build_catalog_http_client, build_tester_http_client_with_proxy, ModelsCatalogService,
    ProxyConfig,
};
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
    /// Hot-rebuilt whenever `Settings::proxy` changes.
    tester_http: RwLock<reqwest::Client>,
    /// Plain client for fetching the public models.dev catalog.
    catalog_http: RwLock<reqwest::Client>,
    /// Active Endpoint Lab probe/chat cancellation handles keyed by `runId`.
    pub tester_runs: Mutex<HashMap<String, watch::Sender<bool>>>,
    /// Dynamic `models.dev` catalog with local disk cache + ETag refresh.
    pub models_catalog: Arc<ModelsCatalogService>,
}

impl Shared {
    pub fn new(data_dir: PathBuf, store: Store, settings: Settings) -> anyhow::Result<Self> {
        let tester_http = match build_tester_http_client_with_proxy(&settings.proxy) {
            Ok(client) => client,
            Err(err) => {
                tracing::warn!(
                    error = %err,
                    "failed to build dedicated tester HTTP client with configured proxy; falling back to system proxy"
                );
                build_tester_http_client_with_proxy(&ProxyConfig::default()).or_else(|_| {
                    reqwest::Client::builder()
                        .redirect(reqwest::redirect::Policy::none())
                        .build()
                })?
            }
        };
        let catalog_http = match build_catalog_http_client(&settings.proxy) {
            Ok(client) => client,
            Err(err) => {
                tracing::warn!(
                    error = %err,
                    "failed to build catalog HTTP client with configured proxy; falling back to default"
                );
                build_catalog_http_client(&ProxyConfig::default())?
            }
        };
        let models_catalog = Arc::new(ModelsCatalogService::load(&data_dir));
        Ok(Self {
            data_dir,
            store,
            settings: RwLock::new(settings),
            settings_lock: tokio::sync::Mutex::new(()),
            tester_http: RwLock::new(tester_http),
            catalog_http: RwLock::new(catalog_http),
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

    pub fn tester_http(&self) -> reqwest::Client {
        self.tester_http
            .read()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    pub fn catalog_http(&self) -> reqwest::Client {
        self.catalog_http
            .read()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    /// Rebuild both HTTP clients when proxy settings change, taking effect immediately
    /// without restarting the desktop app.
    pub fn rebuild_http_clients(&self, proxy: &ProxyConfig) -> Result<(), modelprobe_core::Error> {
        let next_tester = build_tester_http_client_with_proxy(proxy)?;
        let next_catalog = build_catalog_http_client(proxy)?;
        *self.tester_http.write().unwrap_or_else(|p| p.into_inner()) = next_tester;
        *self.catalog_http.write().unwrap_or_else(|p| p.into_inner()) = next_catalog;
        Ok(())
    }
}
