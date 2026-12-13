//! Local-only regression tests for scheduling primary and active probes.

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::{routing::post, Json, Router};
use modelprobe_core::tester::{
    build_tester_http_client, run_probe_batch, run_probe_batch_with_protocols, BatchProbeOptions,
    CapabilityKey, NoopProbeProgressObserver, ProbeErrorCategory, ProbeModelStatus, ProbeProfile,
    ProbeProgressObserver, ProtocolKind, TesterProbePhase, TesterProbeProgress,
};
use serde_json::{json, Value};
use tokio::sync::{watch, Barrier, Notify};
use tokio::time::{sleep, timeout};

async fn batch(router: Router, concurrency: usize, count: usize) -> BatchProbeOptions {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base_url = format!("http://{}/v1", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    BatchProbeOptions {
        run_id: "scheduled".into(),
        base_url,
        raw_url_mode: false,
        secret: None,
        protocol: ProtocolKind::OpenAiChat,
        models: (0..count).map(|i| format!("model-{i}")).collect(),
        profile: ProbeProfile::Deep,
        custom_prompt: None,
        concurrency,
        language: "en".into(),
        active_capabilities: vec![CapabilityKey::Vision, CapabilityKey::StructuredOutput],
        client_identity: None,
    }
}

fn rate_limit(seconds: &'static str) -> Response {
    (
        StatusCode::TOO_MANY_REQUESTS,
        [("retry-after", seconds)],
        Json(json!({"error":{"message":"slow down"}})),
    )
        .into_response()
}

fn ok() -> Response {
    Json(json!({"choices":[{"message":{"content":"red"}}]})).into_response()
}

#[tokio::test]
async fn capability_retry_after_delays_next_capability_and_next_model() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let record = calls.clone();
    let router = Router::new().route(
        "/v1/chat/completions",
        post(move |Json(body): Json<Value>| {
            let record = record.clone();
            async move {
                record.lock().unwrap().push(Instant::now());
                if body["model"] == "model-0" && body["stream"] == false {
                    return rate_limit("1");
                }
                ok()
            }
        }),
    );
    let opts = batch(router, 1, 2).await;
    let (_tx, cancel) = watch::channel(false);
    let results = run_probe_batch(
        &build_tester_http_client().unwrap(),
        opts,
        cancel,
        Arc::new(NoopProbeProgressObserver),
    )
    .await;

    assert_eq!(results[0].status, ProbeModelStatus::Passed);
    assert_eq!(results[0].active_probes.len(), 2);
    for outcome in &results[0].active_probes {
        assert!(!outcome.passed);
        assert!(outcome.detail.as_deref().unwrap().contains("HTTP 429"));
    }
    let calls = calls.lock().unwrap();
    assert_eq!(calls.len(), 6, "a 429 must not replay a billable probe");
    // Model 0: primary, limited vision, limited structured output. Model 1:
    // primary, vision, structured output.
    assert!(calls[2] - calls[1] >= Duration::from_millis(950));
    assert!(calls[3] - calls[2] >= Duration::from_millis(950));
}

#[tokio::test]
async fn primary_and_capability_429s_share_one_serial_gate() {
    let both_started = Arc::new(Barrier::new(2));
    let in_flight = Arc::new(AtomicUsize::new(0));
    let peak = Arc::new(AtomicUsize::new(0));
    let max_seen = peak.clone();
    let router = Router::new().route(
        "/v1/chat/completions",
        post(move |Json(body): Json<Value>| {
            let both_started = both_started.clone();
            let in_flight = in_flight.clone();
            let max_seen = max_seen.clone();
            async move {
                if body["model"] == "model-0" && body["stream"] == true {
                    return ok();
                }
                if body["model"] == "model-1"
                    || (body["model"] == "model-0" && body["response_format"].is_null())
                {
                    both_started.wait().await;
                    return rate_limit("1");
                }
                let count = in_flight.fetch_add(1, Ordering::SeqCst) + 1;
                max_seen.fetch_max(count, Ordering::SeqCst);
                sleep(Duration::from_millis(20)).await;
                in_flight.fetch_sub(1, Ordering::SeqCst);
                ok()
            }
        }),
    );

    let opts = batch(router, 2, 4).await;
    let (_tx, cancel) = watch::channel(false);
    let results = timeout(
        Duration::from_secs(5),
        run_probe_batch(
            &build_tester_http_client().unwrap(),
            opts,
            cancel,
            Arc::new(NoopProbeProgressObserver),
        ),
    )
    .await
    .unwrap();
    assert_eq!(results[0].active_probes.len(), 2);
    assert_eq!(results[1].http_status, Some(429));
    assert_eq!(peak.load(Ordering::SeqCst), 1);
}

#[derive(Default)]
struct Progress(Mutex<Vec<(TesterProbePhase, usize)>>);

impl ProbeProgressObserver for Progress {
    fn on_progress(&self, event: TesterProbeProgress) {
        self.0.lock().unwrap().push((event.phase, event.completed));
    }
}

#[tokio::test]
async fn cancelling_deep_backoff_stops_queued_work_and_finishes_each_model_once() {
    cancel_during_capability(true).await;
}

#[tokio::test]
async fn cancelling_in_flight_capability_stops_queued_work_and_finishes_each_model_once() {
    cancel_during_capability(false).await;
}

async fn cancel_during_capability(backoff: bool) {
    let started = Arc::new(Notify::new());
    let calls = Arc::new(AtomicUsize::new(0));
    let seen = calls.clone();
    let notify = started.clone();
    let router = Router::new().route(
        "/v1/chat/completions",
        post(move |Json(body): Json<Value>| {
            let seen = seen.clone();
            let notify = notify.clone();
            async move {
                seen.fetch_add(1, Ordering::SeqCst);
                if body["stream"] == true {
                    return ok();
                }
                notify.notify_one();
                if !backoff {
                    sleep(Duration::from_secs(10)).await;
                }
                rate_limit("5")
            }
        }),
    );

    const TOTAL: usize = 1000;
    let opts = batch(router, 1, TOTAL).await;
    let (tx, cancel) = watch::channel(false);
    let events = Arc::new(Progress::default());
    let observer = events.clone();
    let task = tokio::spawn(async move {
        run_probe_batch_with_protocols(
            &build_tester_http_client().unwrap(),
            opts,
            HashMap::from([("model-3".to_string(), ProtocolKind::AnthropicMessages)]),
            cancel,
            observer,
        )
        .await
    });
    timeout(Duration::from_secs(2), started.notified())
        .await
        .unwrap();
    sleep(Duration::from_millis(50)).await;
    assert!(
        tx.receiver_count() < 10,
        "pending models allocated cancellation receivers"
    );
    tx.send(true).unwrap();
    let results = timeout(Duration::from_secs(1), task)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!(results.len(), TOTAL);
    assert_eq!(results[3].protocol, ProtocolKind::AnthropicMessages);
    for (i, result) in results.iter().enumerate() {
        assert_eq!(result.model_id, format!("model-{i}"));
        assert_eq!(result.error_category, Some(ProbeErrorCategory::Cancelled));
    }
    let events = events.0.lock().unwrap();
    assert_eq!(events.len(), TOTAL + 1);
    assert_eq!(events[0], (TesterProbePhase::Running, 0));
    for (n, event) in events[1..].iter().enumerate() {
        assert_eq!(*event, (TesterProbePhase::Done, n + 1));
    }
}

#[tokio::test]
async fn parameter_retry_waits_for_another_models_retry_after() {
    let barrier = Arc::new(Barrier::new(2));
    let router = Router::new().route(
        "/v1/chat/completions",
        post(move |Json(body): Json<Value>| {
            let barrier = barrier.clone();
            async move {
                if body.get("max_completion_tokens").is_some() {
                    return ok();
                }
                barrier.wait().await;
                if body["model"] == "model-0" {
                    return rate_limit("1");
                }
                sleep(Duration::from_millis(75)).await;
                (
                    StatusCode::BAD_REQUEST,
                    Json(json!({"error":{"message":"use max_completion_tokens"}})),
                )
                    .into_response()
            }
        }),
    );
    let mut opts = batch(router, 2, 2).await;
    opts.active_capabilities.clear();
    let (_tx, cancel) = watch::channel(false);
    let start = Instant::now();
    let results = timeout(
        Duration::from_secs(5),
        run_probe_batch(
            &build_tester_http_client().unwrap(),
            opts,
            cancel,
            Arc::new(NoopProbeProgressObserver),
        ),
    )
    .await
    .unwrap();
    assert_eq!(results[0].http_status, Some(429));
    assert_eq!(results[1].status, ProbeModelStatus::Passed);
    assert_eq!(results[1].retry_usage.as_ref().unwrap().count, 1);
    assert!(start.elapsed() >= Duration::from_millis(950));
}
