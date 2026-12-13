//! Concurrent batch probe runner with bounded concurrency (`1..=8`), adaptive
//! HTTP 429 throttling (dropping to concurrency 1 + honoring `Retry-After`
//! capped at 5s), immediate stream cancellation via `watch::Receiver<bool>`,
//! and per-model progress callbacks (`CONTRACT.md` §3.4.2 & §3.4.3).

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures::{stream, StreamExt};
use tokio::sync::{watch, Semaphore, SemaphorePermit};
use tokio::time::Instant;

use super::active_probes::run_active_probes_with_throttle;
use super::capabilities::{is_image_gen_name, is_tts_name};
use super::protocols::{probe_model_in_slot, ProbeModelRequest};
use super::{
    CapabilityKey, ProbeErrorCategory, ProbeModelResult, ProbeModelStatus, ProbeProfile,
    ProtocolKind, SecretString, TesterProbePhase, TesterProbeProgress,
};

pub const DEFAULT_CONCURRENCY: usize = 3;
pub const MIN_CONCURRENCY: usize = 1;
pub const MAX_CONCURRENCY: usize = 8;
const MAX_RETRY_AFTER_SECS: u64 = 5;

pub trait ProbeProgressObserver: Send + Sync {
    fn on_progress(&self, progress: TesterProbeProgress);
}

pub struct NoopProbeProgressObserver;

impl ProbeProgressObserver for NoopProbeProgressObserver {
    fn on_progress(&self, _progress: TesterProbeProgress) {}
}

#[derive(Debug, Clone)]
pub struct BatchProbeOptions {
    pub run_id: String,
    pub base_url: String,
    pub raw_url_mode: bool,
    pub secret: Option<SecretString>,
    pub protocol: ProtocolKind,
    pub models: Vec<String>,
    pub profile: ProbeProfile,
    pub custom_prompt: Option<String>,
    pub concurrency: usize,
    pub language: String,
    pub active_capabilities: Vec<CapabilityKey>,
    /// Wire-client identity override for every request of this run
    /// (probe + Tier-2 active probes); `None` keeps `ModelProbe/<version>`.
    pub client_identity: Option<String>,
}

/// Execute a batch of model probes concurrently, emitting `running` and `done`
/// progress updates and returning results in the caller's exact `models` order.
pub async fn run_probe_batch(
    http: &reqwest::Client,
    options: BatchProbeOptions,
    cancel: watch::Receiver<bool>,
    observer: Arc<dyn ProbeProgressObserver>,
) -> Vec<ProbeModelResult> {
    run_probe_batch_with_protocols(http, options, HashMap::new(), cancel, observer).await
}

/// As in [`run_probe_batch`], with per-model routing for automatic protocol
/// selection. Unlisted models use `options.protocol`.
pub async fn run_probe_batch_with_protocols(
    http: &reqwest::Client,
    options: BatchProbeOptions,
    model_protocols: HashMap<String, ProtocolKind>,
    cancel: watch::Receiver<bool>,
    observer: Arc<dyn ProbeProgressObserver>,
) -> Vec<ProbeModelResult> {
    let total = options.models.len();
    let concurrency = options.concurrency.clamp(MIN_CONCURRENCY, MAX_CONCURRENCY);
    let throttle = ProbeThrottle::new(concurrency);
    let completed = AtomicUsize::new(0);

    // Only materialise up to `concurrency` model futures. Dropping the batch
    // drops the requests too, without leaving detached Tokio tasks running.
    let probe = async |idx: usize| {
        let model_id = &options.models[idx];
        let protocol = model_protocols
            .get(model_id)
            .copied()
            .unwrap_or(options.protocol);
        let mut cancel_rx = cancel.clone();
        let Some(permit) = throttle.acquire(&mut cancel_rx).await else {
            return (idx, cancelled_result(model_id, protocol));
        };

        observer.on_progress(TesterProbeProgress {
            run_id: options.run_id.clone(),
            model_id: model_id.clone(),
            phase: TesterProbePhase::Running,
            completed: completed.load(Ordering::Relaxed),
            total,
            result: None,
        });

        let req = ProbeModelRequest {
            base_url: options.base_url.clone(),
            raw_url_mode: options.raw_url_mode,
            secret: options.secret.clone(),
            protocol,
            model_id: model_id.clone(),
            profile: options.profile,
            custom_prompt: options.custom_prompt.clone(),
            language: options.language.clone(),
            client_identity: options.client_identity.clone(),
        };
        let mut result = probe_model_in_slot(http, &req, cancel_rx.clone(), Some(permit)).await;
        if result.http_status == Some(429)
            || result.error_category == Some(ProbeErrorCategory::RateLimited)
        {
            throttle.rate_limited(
                result
                    .response_headers
                    .get("retry-after")
                    .map(String::as_str),
            );
        }
        if result.status == ProbeModelStatus::Passed
            && !options.active_capabilities.is_empty()
            && !is_image_gen_name(model_id)
            && !is_tts_name(model_id)
        {
            result.active_probes = run_active_probes_with_throttle(
                http,
                &options.base_url,
                options.raw_url_mode,
                options.secret.as_ref(),
                options.client_identity.as_deref(),
                result.protocol,
                model_id,
                &options.active_capabilities,
                cancel_rx.clone(),
                &throttle,
            )
            .await;
            if *cancel_rx.borrow() {
                result.status = ProbeModelStatus::Failed;
                result.error_category = Some(ProbeErrorCategory::Cancelled);
                result.error_detail = Some("capability probing cancelled".into());
            }
        }
        (idx, result)
    };

    let mut pending = stream::iter(0..total)
        .map(probe)
        .buffer_unordered(concurrency);
    let mut ordered = vec![None; total];
    while let Some((idx, result)) = pending.next().await {
        observer.on_progress(TesterProbeProgress {
            run_id: options.run_id.clone(),
            model_id: result.model_id.clone(),
            phase: TesterProbePhase::Done,
            completed: completed.fetch_add(1, Ordering::Relaxed) + 1,
            total,
            result: Some(result.clone()),
        });
        ordered[idx] = Some(result);
    }
    ordered.into_iter().map(Option::unwrap).collect()
}

#[derive(Clone, Copy)]
struct Backoff {
    hits: usize,
    until: Instant,
}

/// One gate per batch, shared by primary requests and active probes. Taking
/// every permit after the second 429 drains any in-flight parallel requests
/// before resuming serially. Initial queueing is excluded from probe timings.
pub(super) struct ProbeThrottle {
    slots: Semaphore,
    capacity: u32,
    backoff: Mutex<Backoff>,
}

/// A retry must release its own permit before queueing again. In particular,
/// serial mode needs every permit and cannot drain while one is retained.
pub(super) struct ProbeSlot<'a> {
    throttle: &'a ProbeThrottle,
    _permit: SemaphorePermit<'a>,
}

impl<'a> ProbeSlot<'a> {
    pub(super) async fn reacquire(self, cancel: &mut watch::Receiver<bool>) -> Option<Self> {
        let throttle = self.throttle;
        drop(self);
        throttle.acquire(cancel).await
    }
}

impl ProbeThrottle {
    pub(super) fn new(concurrency: usize) -> Self {
        Self {
            slots: Semaphore::new(concurrency),
            capacity: concurrency as u32,
            backoff: Mutex::new(Backoff {
                hits: 0,
                until: Instant::now(),
            }),
        }
    }

    pub(super) fn rate_limited(&self, retry_after: Option<&str>) {
        let delay = retry_after.and_then(retry_after_delay);
        let mut backoff = self.backoff.lock().unwrap_or_else(|e| e.into_inner());
        backoff.hits += 1;
        let delay = delay.unwrap_or_else(|| Duration::from_secs(u64::from(backoff.hits >= 2)));
        backoff.until = backoff.until.max(Instant::now() + delay);
    }

    pub(super) async fn acquire(
        &self,
        cancel: &mut watch::Receiver<bool>,
    ) -> Option<ProbeSlot<'_>> {
        tokio::select! {
            biased;
            _ = cancel.wait_for(|cancelled| *cancelled) => None,
            permit = self.wait_for_turn() => Some(ProbeSlot { throttle: self, _permit: permit }),
        }
    }

    async fn wait_for_turn(&self) -> SemaphorePermit<'_> {
        let mut count = 1;
        loop {
            let permit = self
                .slots
                .acquire_many(count)
                .await
                .expect("batch gate never closes");
            let backoff = *self.backoff.lock().unwrap_or_else(|e| e.into_inner());
            let needed = if backoff.hits >= 2 { self.capacity } else { 1 };
            if count == needed && backoff.until <= Instant::now() {
                return permit;
            }
            drop(permit);
            count = needed;
            if backoff.until > Instant::now() {
                tokio::time::sleep_until(backoff.until).await;
            }
            // Another 429 may have extended the deadline or switched the
            // batch to serial execution while we waited.
        }
    }
}

fn retry_after_delay(value: &str) -> Option<Duration> {
    let value = value.trim();
    let delay = match value.parse::<u64>() {
        Ok(secs) => Duration::from_secs(secs),
        Err(_) => {
            let date = chrono::DateTime::parse_from_rfc2822(value).ok()?;
            (date.to_utc() - chrono::Utc::now())
                .to_std()
                .unwrap_or_default()
        }
    };
    Some(delay.min(Duration::from_secs(MAX_RETRY_AFTER_SECS)))
}

fn cancelled_result(model_id: &str, protocol: ProtocolKind) -> ProbeModelResult {
    ProbeModelResult {
        model_id: model_id.to_string(),
        protocol,
        status: ProbeModelStatus::Failed,
        ttft_ms: None,
        total_ms: 0,
        output_tokens: None,
        input_tokens: None,
        cache_read_tokens: None,
        cache_creation_tokens: None,
        tokens_per_sec: None,
        reply_preview: None,
        full_reply: None,
        returned_model: None,
        model_mismatch: false,
        repetition_warning: false,
        http_status: None,
        error_category: Some(ProbeErrorCategory::Cancelled),
        error_detail: Some("probe cancelled".into()),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_after_accepts_http_dates_and_caps_waits() {
        let cap = Duration::from_secs(MAX_RETRY_AFTER_SECS);
        let future = (chrono::Utc::now() + chrono::Duration::minutes(5))
            .format("%a, %d %b %Y %T GMT")
            .to_string();
        assert_eq!(retry_after_delay(" 1 "), Some(Duration::from_secs(1)));
        assert_eq!(retry_after_delay("900"), Some(cap));
        assert_eq!(retry_after_delay(&future), Some(cap));
        assert_eq!(
            retry_after_delay("Sun, 06 Nov 1994 08:49:37 GMT"),
            Some(Duration::ZERO)
        );
        assert_eq!(retry_after_delay("unknown"), None);
    }
}
