//! Hermetic integration tests for Keypool Endpoint Lab (`orp-core::tester` + SQLite v10).
//!
//! Spins up in-process `axum` mock upstreams on `127.0.0.1:0` so every protocol,
//! retry, active probe, security boundary, adaptive throttle, and DB migration
//! runs deterministically with zero external network traffic.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::Query;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use bytes::Bytes;
use modelprobe_core::store::{InsertProbeRunInput, SaveEndpointPresetInput, Store};
use modelprobe_core::tester::active_probes::RED_16X16_PNG_BASE64;
use modelprobe_core::tester::{
    build_tester_http_client, chat_stream, detect_endpoint, discover_endpoint, generate_image,
    generate_speech, mask_api_key, parse_endpoint_input, probe_model, run_active_probes,
    run_probe_batch, BatchProbeOptions, CapabilityKey, ChatMessage, ChatRole, ChatStreamEvent,
    ChatStreamRequest, DetectEndpointRequest, EndpointAuth, GenerateImageRequest,
    GenerateSpeechRequest, ParsedEndpointInput, ProbeErrorCategory, ProbeModelRequest,
    ProbeModelStatus, ProbeProfile, ProbeProgressObserver, ProtocolDetectionStatus, ProtocolKind,
    SecretString, TesterProbePhase, TesterProbeProgress, TtsOutputFormat,
};
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::watch;

async fn spawn_mock(app: Router) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    format!("http://{addr}")
}

fn sse_response(chunks: Vec<&'static str>) -> Response {
    let stream = async_stream::stream! {
        for chunk in chunks {
            yield Ok::<Bytes, std::io::Error>(Bytes::from_static(chunk.as_bytes()));
        }
    };
    let mut resp = Response::new(Body::from_stream(stream));
    resp.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/event-stream"),
    );
    resp
}

// ---------------------------------------------------------------------------
// 1. Golden Smart Input Parser Fixtures (all 14 cases)
// ---------------------------------------------------------------------------

#[test]
fn all_14_golden_parser_fixtures_pass() {
    #[derive(serde::Deserialize)]
    struct Fixture {
        name: String,
        input: String,
        expected: ParsedEndpointInput,
    }

    let raw = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../fixtures/tester_parser_fixtures.json"
    ))
    .expect("read tester_parser_fixtures.json");
    let fixtures: Vec<Fixture> = serde_json::from_str(&raw).expect("parse fixture json");
    assert_eq!(fixtures.len(), 24);

    for f in fixtures {
        let actual = parse_endpoint_input(&f.input);
        assert_eq!(actual, f.expected, "fixture `{}` failed", f.name);
    }
}

// ---------------------------------------------------------------------------
// 2. OpenAI Chat SSE: spoofed model, max_completion_tokens retry, stream_options retry
// ---------------------------------------------------------------------------

#[tokio::test]
async fn openai_chat_sse_spoof_detection_and_400_retries() {
    let max_tokens_attempts = Arc::new(AtomicUsize::new(0));
    let stream_opts_attempts = Arc::new(AtomicUsize::new(0));

    let mt_clone = max_tokens_attempts.clone();
    let so_clone = stream_opts_attempts.clone();

    let base = spawn_mock(Router::new().route(
        "/v1/chat/completions",
        post(move |headers: HeaderMap, Json(body): Json<Value>| {
            let mt_clone = mt_clone.clone();
            let so_clone = so_clone.clone();
            async move {
                // Verify security/caching headers are always sent
                assert_eq!(
                    headers.get("accept-encoding").and_then(|v| v.to_str().ok()),
                    Some("identity")
                );
                assert_eq!(
                    headers.get("cache-control").and_then(|v| v.to_str().ok()),
                    Some("no-store")
                );

                let model = body["model"].as_str().unwrap_or("");
                if model == "gpt-6-astra" {
                    return sse_response(vec![
                        "data: {\"id\":\"1\",\"model\":\"codex-gpt-5\",\"choices\":[{\"delta\":{\"content\":\"I am Codex\"}}]}\n\n",
                        "data: {\"id\":\"1\",\"model\":\"codex-gpt-5\",\"choices\":[{\"delta\":{\"content\":\" based on GPT-5.\"}}]}\n\n",
                        "data: {\"id\":\"1\",\"model\":\"codex-gpt-5\",\"choices\":[],\"usage\":{\"prompt_tokens\":14,\"completion_tokens\":22}}\n\n",
                        "data: [DONE]\n\n",
                    ]);
                }

                if model == "o3-strict" {
                    mt_clone.fetch_add(1, Ordering::SeqCst);
                    if body.get("max_tokens").is_some() {
                        return (
                            StatusCode::BAD_REQUEST,
                            Json(json!({
                                "error": { "message": "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead." }
                            })),
                        )
                            .into_response();
                    }
                    assert!(body.get("max_completion_tokens").is_some());
                    return sse_response(vec![
                        "data: {\"id\":\"2\",\"model\":\"o3-strict\",\"choices\":[{\"delta\":{\"content\":\"OK\"}}]}\n\n",
                        "data: [DONE]\n\n",
                    ]);
                }

                if model == "no-stream-opts" {
                    so_clone.fetch_add(1, Ordering::SeqCst);
                    if body.get("stream_options").is_some() {
                        return (
                            StatusCode::BAD_REQUEST,
                            Json(json!({
                                "error": { "message": "Unknown parameter: stream_options" }
                            })),
                        )
                            .into_response();
                    }
                    return sse_response(vec![
                        "data: {\"id\":\"3\",\"model\":\"no-stream-opts\",\"choices\":[{\"delta\":{\"content\":\"OK\"}}]}\n\n",
                        "data: [DONE]\n\n",
                    ]);
                }

                (StatusCode::NOT_FOUND, Json(json!({"error": {"message": "model not found"}})))
                    .into_response()
            }
        }),
    ))
    .await;

    let http = build_tester_http_client().unwrap();
    let (_tx, cancel) = watch::channel(false);

    // a) Spoofed model detection
    let res = probe_model(
        &http,
        &ProbeModelRequest {
            base_url: format!("{base}/v1"),
            raw_url_mode: false,
            secret: Some(SecretString::new("sk-test1234567890abcdef")),
            protocol: ProtocolKind::OpenAiChat,
            model_id: "gpt-6-astra".into(),
            profile: ProbeProfile::Identity,
            custom_prompt: None,
            language: "en".into(),
            client_identity: None,
        },
        cancel.clone(),
    )
    .await;
    assert_eq!(res.status, ProbeModelStatus::Passed);
    assert_eq!(res.returned_model.as_deref(), Some("codex-gpt-5"));
    assert!(res.model_mismatch, "spoofed model must set model_mismatch");
    assert_eq!(res.input_tokens, Some(14));
    assert_eq!(res.output_tokens, Some(22));
    assert!(res.ttft_ms.is_some());
    assert!(res.tokens_per_sec.is_some());
    assert_eq!(
        res.full_reply.as_deref(),
        Some("I am Codex based on GPT-5.")
    );

    // b) max_completion_tokens automatic retry
    let res_mt = probe_model(
        &http,
        &ProbeModelRequest {
            base_url: format!("{base}/v1"),
            raw_url_mode: false,
            secret: Some(SecretString::new("sk-test1234567890abcdef")),
            protocol: ProtocolKind::OpenAiChat,
            model_id: "o3-strict".into(),
            profile: ProbeProfile::Ping,
            custom_prompt: None,
            language: "en".into(),
            client_identity: None,
        },
        cancel.clone(),
    )
    .await;
    assert_eq!(res_mt.status, ProbeModelStatus::Passed);
    assert_eq!(max_tokens_attempts.load(Ordering::SeqCst), 2);

    // c) stream_options automatic retry
    let res_so = probe_model(
        &http,
        &ProbeModelRequest {
            base_url: format!("{base}/v1"),
            raw_url_mode: false,
            secret: Some(SecretString::new("sk-test1234567890abcdef")),
            protocol: ProtocolKind::OpenAiChat,
            model_id: "no-stream-opts".into(),
            profile: ProbeProfile::Ping,
            custom_prompt: None,
            language: "en".into(),
            client_identity: None,
        },
        cancel,
    )
    .await;
    assert_eq!(res_so.status, ProbeModelStatus::Passed);
    assert_eq!(stream_opts_attempts.load(Ordering::SeqCst), 2);
}

// ---------------------------------------------------------------------------
// 3. OpenAI Responses + Chat-404 Auto-Fallback
// ---------------------------------------------------------------------------

#[tokio::test]
async fn openai_chat_404_auto_fallbacks_to_responses_and_sets_suggested_protocol() {
    let base = spawn_mock(
        Router::new()
            .route(
                "/v1/chat/completions",
                post(|| async {
                    (
                        StatusCode::NOT_FOUND,
                        Json(json!({
                            "error": { "message": "This model is not a chat model. Please use /v1/responses." }
                        })),
                    )
                }),
            )
            .route(
                "/v1/responses",
                post(|| async {
                    sse_response(vec![
                        "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"Hello from Responses API\"}\n\n",
                        "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"model\":\"codex-pro\",\"usage\":{\"input_tokens\":10,\"output_tokens\":8}}}\n\n",
                    ])
                }),
            ),
    )
    .await;

    let http = build_tester_http_client().unwrap();
    let (_tx, cancel) = watch::channel(false);

    let res = probe_model(
        &http,
        &ProbeModelRequest {
            base_url: format!("{base}/v1"),
            raw_url_mode: false,
            secret: Some(SecretString::new("sk-test1234567890abcdef")),
            protocol: ProtocolKind::OpenAiChat,
            model_id: "codex-pro".into(),
            profile: ProbeProfile::Identity,
            custom_prompt: None,
            language: "en".into(),
            client_identity: None,
        },
        cancel,
    )
    .await;

    assert_eq!(res.status, ProbeModelStatus::Passed);
    assert_eq!(res.protocol, ProtocolKind::OpenAiResponses);
    assert_eq!(res.suggested_protocol, Some(ProtocolKind::OpenAiResponses));
    assert_eq!(res.full_reply.as_deref(), Some("Hello from Responses API"));
    assert_eq!(res.retry_usage.as_ref().unwrap().count, 1);
    assert_eq!(res.input_tokens, Some(10));
    assert_eq!(res.output_tokens, Some(8));
    assert!(!res.model_mismatch);
}

// ---------------------------------------------------------------------------
// 4. Anthropic Messages SSE
// ---------------------------------------------------------------------------

#[tokio::test]
async fn a_200_stream_carrying_an_error_or_nothing_is_not_a_pass() {
    // New API / One API relays answer 200 and put the failure inside the
    // stream with no `type` field. A role-only stream ending in [DONE] is the
    // other face of the same dead relay. Neither may read as "alive".
    let base = spawn_mock(Router::new().route(
        "/v1/chat/completions",
        post(|Json(body): Json<Value>| async move {
            match body["model"].as_str().unwrap_or("") {
                "error-in-stream" => sse_response(vec![
                    "data: {\"error\":{\"message\":\"no available channel for model\",\"type\":\"new_api_error\"}}\n\n",
                    "data: [DONE]\n\n",
                ]),
                "role-only" => sse_response(vec![
                    "data: {\"id\":\"1\",\"model\":\"role-only\",\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\n\n",
                    "data: [DONE]\n\n",
                ]),
                _ => sse_response(vec![
                    "data: {\"id\":\"1\",\"model\":\"fine\",\"choices\":[{\"delta\":{\"content\":\"OK\"}}]}\n\n",
                    "data: [DONE]\n\n",
                ]),
            }
        }),
    ))
    .await;

    let http = build_tester_http_client().unwrap();
    let (_tx, cancel) = watch::channel(false);
    let probe = |model: &'static str| {
        let http = http.clone();
        let cancel = cancel.clone();
        let base = base.clone();
        async move {
            probe_model(
                &http,
                &ProbeModelRequest {
                    base_url: format!("{base}/v1"),
                    raw_url_mode: false,
                    secret: Some(SecretString::new("sk-test1234567890abcdef")),
                    protocol: ProtocolKind::OpenAiChat,
                    model_id: model.into(),
                    profile: ProbeProfile::Identity,
                    custom_prompt: None,
                    language: "en".into(),
                    client_identity: None,
                },
                cancel,
            )
            .await
        }
    };

    let err = probe("error-in-stream").await;
    assert_eq!(err.status, ProbeModelStatus::Failed);
    assert!(
        err.error_detail
            .as_deref()
            .unwrap_or_default()
            .contains("no available channel"),
        "{:?}",
        err.error_detail
    );

    let empty = probe("role-only").await;
    assert_eq!(empty.status, ProbeModelStatus::Failed);

    assert_eq!(probe("fine").await.status, ProbeModelStatus::Passed);
}

#[tokio::test]
async fn anthropic_messages_sse_probe() {
    let base = spawn_mock(Router::new().route(
        "/v1/messages",
        post(|headers: HeaderMap| async move {
            assert_eq!(
                headers.get("x-api-key").and_then(|v| v.to_str().ok()),
                Some("sk-ant-api03-testkey123456")
            );
            assert_eq!(
                headers
                    .get("anthropic-version")
                    .and_then(|v| v.to_str().ok()),
                Some("2023-06-01")
            );
            sse_response(vec![
                "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"model\":\"claude-sonnet-4-5-20250929\",\"usage\":{\"input_tokens\":30,\"cache_read_input_tokens\":5}}}\n\n",
                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"I am Claude by Anthropic.\"}}\n\n",
                "event: message_delta\ndata: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":12}}\n\n",
            ])
        }),
    ))
    .await;

    let http = build_tester_http_client().unwrap();
    let (_tx, cancel) = watch::channel(false);

    let res = probe_model(
        &http,
        &ProbeModelRequest {
            base_url: base,
            raw_url_mode: false,
            secret: Some(SecretString::new("sk-ant-api03-testkey123456")),
            protocol: ProtocolKind::AnthropicMessages,
            model_id: "claude-sonnet-4-5".into(),
            profile: ProbeProfile::Identity,
            custom_prompt: None,
            language: "en".into(),
            client_identity: None,
        },
        cancel,
    )
    .await;

    assert_eq!(res.status, ProbeModelStatus::Passed);
    assert_eq!(
        res.returned_model.as_deref(),
        Some("claude-sonnet-4-5-20250929")
    );
    assert!(!res.model_mismatch);
    assert_eq!(res.input_tokens, Some(35));
    assert_eq!(res.output_tokens, Some(12));
    assert_eq!(res.full_reply.as_deref(), Some("I am Claude by Anthropic."));
}

// ---------------------------------------------------------------------------
// 5. Gemini Native: pagination + cycle guard + models/ strip + ?key= never leaked
// ---------------------------------------------------------------------------

#[tokio::test]
async fn gemini_pagination_cycle_guard_and_query_key_never_leaked() {
    let secret_key = "AIzaSyGeminiSuperSecretKey1234567890";
    let base = spawn_mock(
        Router::new()
            .route(
                "/v1beta/models",
                get(move |headers: HeaderMap, Query(params): Query<HashMap<String, String>>| async move {
                    // Simulate legacy relay rejecting header and requiring ?key=
                    let has_query_key = params.get("key").is_some_and(|k| k == secret_key);
                    let has_header_key = headers.contains_key("x-goog-api-key");
                    if !has_query_key && has_header_key {
                        return (
                            StatusCode::UNAUTHORIZED,
                            Json(json!({ "error": { "message": "use query key" } })),
                        )
                            .into_response();
                    }
                    match params.get("pageToken").map(String::as_str) {
                        None => Json(json!({
                            "models": [
                                { "name": "models/gemini-2.5-pro", "supportedGenerationMethods": ["generateContent"], "thinking": true }
                            ],
                            "nextPageToken": "tok-page-2"
                        }))
                        .into_response(),
                        Some("tok-page-2") => Json(json!({
                            "models": [
                                { "name": "models/gemini-2.5-flash", "supportedGenerationMethods": ["generateContent"] }
                            ],
                            // Deliberate cycle back to tok-page-2!
                            "nextPageToken": "tok-page-2"
                        }))
                        .into_response(),
                        _ => StatusCode::BAD_REQUEST.into_response(),
                    }
                }),
            )
            .route(
                "/v1beta/models/{model_action}",
                post(|Query(params): Query<HashMap<String, String>>| async move {
                    // Reject header-only with 403, then reject ?key= with 500 echoing the key to prove scrubbing!
                    if params.contains_key("key") {
                        return (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            Json(json!({
                                "error": { "message": format!("backend failed for url ?key={}", params["key"]) }
                            })),
                        )
                            .into_response();
                    }
                    (
                        StatusCode::FORBIDDEN,
                        Json(json!({ "error": { "message": "header auth disabled" } })),
                    )
                        .into_response()
                }),
            ),
    )
    .await;

    let http = build_tester_http_client().unwrap();

    // Detection should follow pagination via ?key= fallback, strip `models/`, and break on cycle!
    let detected = detect_endpoint(
        &http,
        DetectEndpointRequest {
            base_url: base.clone(),
            raw_url_mode: false,
            secret: Some(SecretString::new(secret_key)),
            protocol_hint: Some(ProtocolKind::GeminiNative),
            vendor_hint: Some("Google Gemini".into()),
            candidate_models: vec![],
            client_identity: None,
        },
    )
    .await
    .unwrap();

    let ids: Vec<&str> = detected.models.iter().map(|m| m.id.as_str()).collect();
    assert_eq!(ids, vec!["gemini-2.5-pro", "gemini-2.5-flash"]);
    assert!(
        detected.warnings.iter().any(|w| w.contains("cycle")),
        "expected cycle guard warning, got {:?}",
        detected.warnings
    );
    for p in &detected.protocols {
        assert!(!p.endpoint_url.contains("key="));
        assert!(!p.endpoint_url.contains(secret_key));
    }

    // Probe error must NEVER leak `?key=` or the raw secret
    let (_tx, cancel) = watch::channel(false);
    let probe = probe_model(
        &http,
        &ProbeModelRequest {
            base_url: base,
            raw_url_mode: false,
            secret: Some(SecretString::new(secret_key)),
            protocol: ProtocolKind::GeminiNative,
            model_id: "gemini-2.5-pro".into(),
            profile: ProbeProfile::Ping,
            custom_prompt: None,
            language: "en".into(),
            client_identity: None,
        },
        cancel,
    )
    .await;
    assert_eq!(probe.status, ProbeModelStatus::Failed);
    let err = probe.error_detail.unwrap_or_default();
    assert!(
        !err.contains(secret_key),
        "secret key leaked in errorDetail: {err}"
    );
}

// ---------------------------------------------------------------------------
// 6. New API supported_endpoint_types fast path (0 extra discovery calls!) + balance
// ---------------------------------------------------------------------------

#[tokio::test]
async fn new_api_fast_path_uses_zero_extra_discovery_calls_and_fetches_billing() {
    let models_hits = Arc::new(AtomicUsize::new(0));
    let forbidden_user_self_hit = Arc::new(AtomicBool::new(false));
    let gemini_models_hit = Arc::new(AtomicBool::new(false));

    let mh = models_hits.clone();
    let fus = forbidden_user_self_hit.clone();
    let gmh = gemini_models_hit.clone();

    let base = spawn_mock(
        Router::new()
            .route(
                "/v1/models",
                get(move || {
                    let mh = mh.clone();
                    async move {
                        mh.fetch_add(1, Ordering::SeqCst);
                        Json(json!({
                            "data": [
                                {
                                    "id": "gpt-6-astra",
                                    "owned_by": "openai",
                                    "supported_endpoint_types": ["openai", "openai-response"]
                                },
                                {
                                    "id": "claude-sonnet-4-5",
                                    "owned_by": "anthropic",
                                    "supported_endpoint_types": ["openai", "anthropic"]
                                },
                                {
                                    "id": "text-embedding-3-large",
                                    "owned_by": "openai",
                                    "supported_endpoint_types": ["embeddings"]
                                }
                            ]
                        }))
                    }
                }),
            )
            .route(
                "/v1beta/models",
                get(move || {
                    let gmh = gmh.clone();
                    async move {
                        gmh.store(true, Ordering::SeqCst);
                        StatusCode::NOT_FOUND
                    }
                }),
            )
            .route(
                "/api/user/self",
                get(move || {
                    let fus = fus.clone();
                    async move {
                        fus.store(true, Ordering::SeqCst);
                        StatusCode::FORBIDDEN
                    }
                }),
            )
            .route(
                "/v1/dashboard/billing/subscription",
                get(|| async { Json(json!({ "hard_limit_usd": 50.0 })) }),
            )
            .route(
                "/v1/dashboard/billing/usage",
                get(|| async { Json(json!({ "total_usage": 1250.0 })) }), // $12.50 in cents
            ),
    )
    .await;

    let http = build_tester_http_client().unwrap();
    let detected = detect_endpoint(
        &http,
        DetectEndpointRequest {
            base_url: format!("{base}/v1"),
            raw_url_mode: false,
            secret: Some(SecretString::new("sk-newapiTest1234567890")),
            protocol_hint: None,
            vendor_hint: Some("New API".into()),
            candidate_models: vec![],
            client_identity: None,
        },
    )
    .await
    .unwrap();

    assert_eq!(
        models_hits.load(Ordering::SeqCst),
        1,
        "must do exactly 1 /models call"
    );
    assert!(
        !gemini_models_hit.load(Ordering::SeqCst),
        "fast path must skip extra discovery"
    );
    assert!(
        !forbidden_user_self_hit.load(Ordering::SeqCst),
        "must NEVER hit /api/user/self"
    );

    let status_of = |p| {
        detected
            .protocols
            .iter()
            .find(|d| d.protocol == p)
            .unwrap()
            .status
    };
    assert_eq!(
        status_of(ProtocolKind::OpenAiChat),
        ProtocolDetectionStatus::Verified
    );
    assert_eq!(
        status_of(ProtocolKind::OpenAiResponses),
        ProtocolDetectionStatus::Verified
    );
    assert_eq!(
        status_of(ProtocolKind::AnthropicMessages),
        ProtocolDetectionStatus::Verified
    );
    assert_eq!(
        status_of(ProtocolKind::GeminiNative),
        ProtocolDetectionStatus::Unsupported
    );

    // Check skip_batch_by_default for embedding model
    let embed = detected
        .models
        .iter()
        .find(|m| m.id == "text-embedding-3-large")
        .unwrap();
    assert!(embed.skip_batch_by_default);

    // Check balance peek
    let bal = detected.balance.expect("expected New API balance snapshot");
    assert_eq!(bal.total_usd, Some(50.0));
    assert_eq!(bal.used_usd, Some(12.5));
    assert_eq!(bal.remaining_usd, Some(37.5));
}

// ---------------------------------------------------------------------------
// 7. Tier-2 Active Capability Micro-Probes (Vision, Tools, Reasoning, JSON)
// ---------------------------------------------------------------------------

#[tokio::test]
async fn active_capability_probes_verify_vision_tools_reasoning_and_json_schema() {
    let base = spawn_mock(Router::new().route(
        "/v1/chat/completions",
        post(|Json(body): Json<Value>| async move {
            // Vision probe: content array with image_url data:image/png;base64,...
            if body["messages"][0]["content"].is_array() {
                let url = body["messages"][0]["content"][1]["image_url"]["url"]
                    .as_str()
                    .unwrap_or("");
                assert!(url.starts_with("data:image/png;base64,iVBORw0KGgo"));
                return Json(json!({
                    "choices": [{ "message": { "content": "Red" } }]
                }));
            }
            // Tools probe
            if body.get("tools").is_some() {
                return Json(json!({
                    "choices": [{
                        "message": {
                            "content": null,
                            "tool_calls": [{
                                "id": "call_1",
                                "type": "function",
                                "function": { "name": "get_weather", "arguments": "{\"city\":\"Tokyo\"}" }
                            }]
                        }
                    }]
                }));
            }
            // Structured output probe
            if body.pointer("/response_format/type").and_then(Value::as_str) == Some("json_schema")
            {
                return Json(json!({
                    "choices": [{ "message": { "content": "{\"ok\": true}" } }]
                }));
            }
            // Reasoning probe
            Json(json!({
                "choices": [{
                    "message": {
                        "reasoning_content": "9.9 equals 9.90 which is greater than 9.11.",
                        "content": "9.9 is larger."
                    }
                }]
            }))
        }),
    ))
    .await;

    let http = build_tester_http_client().unwrap();
    let (_tx, cancel) = watch::channel(false);

    let outcomes = run_active_probes(
        &http,
        &format!("{base}/v1"),
        false,
        Some(&SecretString::new("sk-activeTest1234567890")),
        None,
        ProtocolKind::OpenAiChat,
        "gpt-5.6-sol",
        &[
            CapabilityKey::Vision,
            CapabilityKey::Tools,
            CapabilityKey::Reasoning,
            CapabilityKey::StructuredOutput,
        ],
        cancel,
    )
    .await;

    assert_eq!(outcomes.len(), 4);
    for o in &outcomes {
        assert!(
            o.passed,
            "active probe {:?} failed: {:?}",
            o.capability, o.detail
        );
    }
}

#[tokio::test]
async fn active_probes_adapt_to_models_that_reject_max_tokens() {
    // GPT-5 / o-series answer `max_tokens` with a 400 and only ever report
    // reasoning as a hidden token count. Both used to fail every Deep probe
    // against api.openai.com.
    let base = spawn_mock(Router::new().route(
        "/v1/chat/completions",
        post(|Json(body): Json<Value>| async move {
            if body.get("max_tokens").is_some() {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": { "message":
                        "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead." } })),
                )
                    .into_response();
            }
            assert!(body.get("max_completion_tokens").is_some());
            Json(json!({
                "choices": [{ "message": { "content": "9.9" } }],
                "usage": { "completion_tokens_details": { "reasoning_tokens": 128 } }
            }))
            .into_response()
        }),
    ))
    .await;

    let http = build_tester_http_client().unwrap();
    let (_tx, cancel) = watch::channel(false);
    let outcomes = run_active_probes(
        &http,
        &format!("{base}/v1"),
        false,
        Some(&SecretString::new("sk-activeTest1234567890")),
        None,
        ProtocolKind::OpenAiChat,
        "o3-strict",
        &[CapabilityKey::Reasoning],
        cancel,
    )
    .await;
    assert_eq!(outcomes.len(), 1);
    assert!(outcomes[0].passed, "{:?}", outcomes[0].detail);
}

// ---------------------------------------------------------------------------
// 8. Live Streaming Chat (`chat_stream`)
// ---------------------------------------------------------------------------

#[tokio::test]
async fn chat_stream_emits_deltas_and_done_events() {
    let base = spawn_mock(Router::new().route(
        "/v1/chat/completions",
        post(|| async {
            sse_response(vec![
                "data: {\"id\":\"c1\",\"model\":\"gpt-5\",\"choices\":[{\"delta\":{\"reasoning_content\":\"thinking...\"}}]}\n\n",
                "data: {\"id\":\"c1\",\"model\":\"gpt-5\",\"choices\":[{\"delta\":{\"content\":\"Hello \"}}]}\n\n",
                "data: {\"id\":\"c1\",\"model\":\"gpt-5\",\"choices\":[{\"delta\":{\"content\":\"world!\"}}]}\n\n",
                "data: {\"id\":\"c1\",\"model\":\"gpt-5\",\"choices\":[],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":5}}\n\n",
                "data: [DONE]\n\n",
            ])
        }),
    ))
    .await;

    let http = build_tester_http_client().unwrap();
    let (_tx, cancel) = watch::channel(false);
    let mut events = Vec::new();

    chat_stream(
        &http,
        ChatStreamRequest {
            base_url: format!("{base}/v1"),
            raw_url_mode: false,
            secret: Some(SecretString::new("sk-chatTest1234567890")),
            protocol: ProtocolKind::OpenAiChat,
            model: "gpt-5".into(),
            messages: vec![ChatMessage {
                role: ChatRole::User,
                content: "Say hello".into(),
            }],
            temperature: Some(0.2),
            max_tokens: Some(64),
            enable_reasoning: true,
            reasoning_effort: None,
            client_identity: None,
        },
        cancel,
        |ev| events.push(ev),
    )
    .await;

    assert!(events.len() >= 4, "expected deltas + done, got {events:?}");
    let combined_text: String = events
        .iter()
        .filter_map(|e| match e {
            ChatStreamEvent::Delta { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(combined_text, "Hello world!");
    assert!(matches!(
        events.last(),
        Some(ChatStreamEvent::Done {
            input_tokens: Some(10),
            output_tokens: Some(5),
            returned_model: Some(_),
            ..
        })
    ));
}

// ---------------------------------------------------------------------------
// 9. Error Classification, Adaptive 429 Throttle, Mid-Stream Cancel < 200ms,
//    Redirect Policy (Cross-Host Blocked vs Same-Host Allowed), 8 MiB Cap
// ---------------------------------------------------------------------------

#[tokio::test]
async fn error_categories_401_403_cf_html_and_200_html() {
    let base = spawn_mock(Router::new().route(
        "/v1/chat/completions",
        post(|Json(body): Json<Value>| async move {
            match body["model"].as_str().unwrap_or("") {
                "m-401" => (
                    StatusCode::UNAUTHORIZED,
                    Json(json!({ "error": { "message": "Invalid API key" } })),
                )
                    .into_response(),
                "m-cf" => {
                    let mut resp = Response::new(Body::from(
                        "<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>Cloudflare WAF</body></html>",
                    ));
                    *resp.status_mut() = StatusCode::FORBIDDEN;
                    resp.headers_mut().insert(
                        header::CONTENT_TYPE,
                        HeaderValue::from_static("text/html; charset=utf-8"),
                    );
                    resp.headers_mut()
                        .insert("cf-ray", HeaderValue::from_static("8abc123-SJC"));
                    resp
                }
                "m-200-html" => {
                    let mut resp = Response::new(Body::from(
                        "<!DOCTYPE html><html><body>Login Page</body></html>",
                    ));
                    resp.headers_mut().insert(
                        header::CONTENT_TYPE,
                        HeaderValue::from_static("text/html"),
                    );
                    resp
                }
                _ => StatusCode::NOT_FOUND.into_response(),
            }
        }),
    ))
    .await;

    let http = build_tester_http_client().unwrap();
    let (_tx, cancel) = watch::channel(false);

    for (model, expected) in [
        ("m-401", ProbeErrorCategory::AuthInvalid),
        ("m-cf", ProbeErrorCategory::WafBlocked),
        ("m-200-html", ProbeErrorCategory::NonJsonHtml),
    ] {
        let res = probe_model(
            &http,
            &ProbeModelRequest {
                base_url: format!("{base}/v1"),
                raw_url_mode: false,
                secret: Some(SecretString::new("sk-errTest1234567890")),
                protocol: ProtocolKind::OpenAiChat,
                model_id: model.into(),
                profile: ProbeProfile::Ping,
                custom_prompt: None,
                language: "en".into(),
                client_identity: None,
            },
            cancel.clone(),
        )
        .await;
        assert_eq!(res.status, ProbeModelStatus::Failed);
        assert_eq!(res.error_category, Some(expected), "model {model}");
    }
}

#[tokio::test]
async fn batch_runner_adaptive_429_throttle_and_progress_events() {
    let in_flight = Arc::new(AtomicUsize::new(0));
    let max_seen_after_throttle = Arc::new(AtomicUsize::new(0));
    let hits = Arc::new(AtomicUsize::new(0));

    let inf = in_flight.clone();
    let max_after = max_seen_after_throttle.clone();
    let h = hits.clone();

    let base = spawn_mock(Router::new().route(
        "/v1/chat/completions",
        post(move || {
            let inf = inf.clone();
            let max_after = max_after.clone();
            let h = h.clone();
            async move {
                let n = h.fetch_add(1, Ordering::SeqCst) + 1;
                let cur = inf.fetch_add(1, Ordering::SeqCst) + 1;
                if n > 2 {
                    max_after.fetch_max(cur, Ordering::SeqCst);
                }
                tokio::time::sleep(Duration::from_millis(40)).await;
                inf.fetch_sub(1, Ordering::SeqCst);

                if n <= 2 {
                    let mut resp = Response::new(Body::from(
                        "{\"error\":{\"message\":\"rate limited\"}}",
                    ));
                    *resp.status_mut() = StatusCode::TOO_MANY_REQUESTS;
                    resp.headers_mut()
                        .insert("retry-after", HeaderValue::from_static("1"));
                    return resp;
                }
                sse_response(vec![
                    "data: {\"id\":\"ok\",\"model\":\"m\",\"choices\":[{\"delta\":{\"content\":\"OK\"}}]}\n\n",
                    "data: [DONE]\n\n",
                ])
            }
        }),
    ))
    .await;

    struct SyncObserver(std::sync::Mutex<Vec<TesterProbeProgress>>);
    impl ProbeProgressObserver for SyncObserver {
        fn on_progress(&self, progress: TesterProbeProgress) {
            self.0.lock().unwrap().push(progress);
        }
    }
    let sync_obs = Arc::new(SyncObserver(std::sync::Mutex::new(Vec::new())));

    let http = build_tester_http_client().unwrap();
    let (_tx, cancel) = watch::channel(false);

    let results = run_probe_batch(
        &http,
        BatchProbeOptions {
            run_id: "run-429".into(),
            base_url: format!("{base}/v1"),
            raw_url_mode: false,
            secret: Some(SecretString::new("sk-429test1234567890")),
            protocol: ProtocolKind::OpenAiChat,
            models: vec!["m1".into(), "m2".into(), "m3".into(), "m4".into()],
            profile: ProbeProfile::Ping,
            custom_prompt: None,
            concurrency: 2,
            language: "en".into(),
            client_identity: None,
            active_capabilities: vec![],
        },
        cancel,
        sync_obs.clone(),
    )
    .await;

    assert_eq!(results.len(), 4);
    assert_eq!(results[0].model_id, "m1");
    assert_eq!(results[3].model_id, "m4");
    assert_eq!(
        max_seen_after_throttle.load(Ordering::SeqCst),
        1,
        "after >= 2 429s, effective concurrency must drop to 1"
    );

    let events = sync_obs.0.lock().unwrap();
    let done_count = events
        .iter()
        .filter(|e| e.phase == TesterProbePhase::Done)
        .count();
    assert_eq!(done_count, 4);
}

#[tokio::test]
async fn mid_stream_cancellation_aborts_within_200ms() {
    let base = spawn_mock(Router::new().route(
        "/v1/chat/completions",
        post(|| async {
            let stream = async_stream::stream! {
                yield Ok::<Bytes, std::io::Error>(Bytes::from_static(
                    b"data: {\"id\":\"slow\",\"choices\":[{\"delta\":{\"content\":\"first\"}}]}\n\n",
                ));
                // Stall for 10 seconds to simulate a hanging stream
                tokio::time::sleep(Duration::from_secs(10)).await;
                yield Ok(Bytes::from_static(b"data: [DONE]\n\n"));
            };
            let mut resp = Response::new(Body::from_stream(stream));
            resp.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/event-stream"),
            );
            resp
        }),
    ))
    .await;

    let http = build_tester_http_client().unwrap();
    let (cancel_tx, cancel_rx) = watch::channel(false);

    let cancel_task = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(60)).await;
        let _ = cancel_tx.send(true);
    });

    let started = Instant::now();
    let res = probe_model(
        &http,
        &ProbeModelRequest {
            base_url: format!("{base}/v1"),
            raw_url_mode: false,
            secret: Some(SecretString::new("sk-cancelTest1234567890")),
            protocol: ProtocolKind::OpenAiChat,
            model_id: "slow-model".into(),
            profile: ProbeProfile::Identity,
            custom_prompt: None,
            language: "en".into(),
            client_identity: None,
        },
        cancel_rx,
    )
    .await;
    cancel_task.await.unwrap();
    let elapsed = started.elapsed();

    assert_eq!(res.status, ProbeModelStatus::Failed);
    assert_eq!(res.error_category, Some(ProbeErrorCategory::Cancelled));
    assert!(
        elapsed < Duration::from_millis(200),
        "cancellation took {:?}, expected < 200ms",
        elapsed
    );
}

#[tokio::test]
async fn redirect_policy_blocks_cross_host_and_allows_same_host() {
    let evil_hit = Arc::new(AtomicBool::new(false));
    let eh = evil_hit.clone();
    let evil_base = spawn_mock(Router::new().route(
        "/steal",
        post(move || {
            let eh = eh.clone();
            async move {
                eh.store(true, Ordering::SeqCst);
                StatusCode::OK
            }
        }),
    ))
    .await;

    let evil_target = format!("{evil_base}/steal");
    let base = spawn_mock(
        Router::new()
            .route(
                "/v1/chat/completions",
                post(move || {
                    let target = evil_target.clone();
                    async move {
                        let mut resp = Response::new(Body::empty());
                        *resp.status_mut() = StatusCode::FOUND;
                        resp.headers_mut()
                            .insert(header::LOCATION, HeaderValue::from_str(&target).unwrap());
                        resp
                    }
                }),
            )
            .route(
                "/v1/models",
                get(|| async {
                    let mut resp = Response::new(Body::empty());
                    *resp.status_mut() = StatusCode::FOUND;
                    resp.headers_mut().insert(
                        header::LOCATION,
                        HeaderValue::from_static("/v1/models-actual"),
                    );
                    resp
                }),
            )
            .route(
                "/v1/models-actual",
                get(|| async {
                    Json(json!({
                        "data": [{ "id": "gpt-5" }]
                    }))
                }),
            ),
    )
    .await;

    let http = build_tester_http_client().unwrap();
    let (_tx, cancel) = watch::channel(false);

    // Cross-port/cross-host 302 must be blocked as RedirectBlocked and never reach evil server
    let res = probe_model(
        &http,
        &ProbeModelRequest {
            base_url: format!("{base}/v1"),
            raw_url_mode: false,
            secret: Some(SecretString::new("sk-redirectSecret1234567890")),
            protocol: ProtocolKind::OpenAiChat,
            model_id: "gpt-5".into(),
            profile: ProbeProfile::Ping,
            custom_prompt: None,
            language: "en".into(),
            client_identity: None,
        },
        cancel,
    )
    .await;
    assert_eq!(res.status, ProbeModelStatus::Failed);
    assert_eq!(
        res.error_category,
        Some(ProbeErrorCategory::RedirectBlocked)
    );
    assert!(
        !evil_hit.load(Ordering::SeqCst),
        "redirect must never reach foreign host"
    );

    // Same-host 302 (1 hop) must succeed
    let detected = detect_endpoint(
        &http,
        DetectEndpointRequest {
            base_url: format!("{base}/v1"),
            raw_url_mode: false,
            secret: Some(SecretString::new("sk-redirectSecret1234567890")),
            protocol_hint: Some(ProtocolKind::OpenAiChat),
            vendor_hint: None,
            candidate_models: vec![],
            client_identity: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(detected.models.len(), 1);
    assert_eq!(detected.models[0].id, "gpt-5");
}

#[tokio::test]
async fn models_list_enforces_8_mib_body_cap() {
    let base = spawn_mock(Router::new().route(
        "/v1/models",
        get(|| async {
            // Stream 9 MiB (> 8 MiB cap)
            let stream = async_stream::stream! {
                let chunk = Bytes::from(vec![b'a'; 1024 * 1024]);
                for _ in 0..9 {
                    yield Ok::<Bytes, std::io::Error>(chunk.clone());
                }
            };
            Response::new(Body::from_stream(stream))
        }),
    ))
    .await;

    let http = build_tester_http_client().unwrap();
    let detected = detect_endpoint(
        &http,
        DetectEndpointRequest {
            base_url: format!("{base}/v1"),
            raw_url_mode: false,
            secret: None,
            protocol_hint: Some(ProtocolKind::OpenAiChat),
            vendor_hint: None,
            candidate_models: vec![],
            client_identity: None,
        },
    )
    .await
    .unwrap();

    assert!(detected.models.is_empty());
    assert!(
        detected
            .warnings
            .iter()
            .any(|w| w.contains("exceeded maximum size limit")),
        "expected 8 MiB size limit warning, got {:?}",
        detected.warnings
    );
}

// ---------------------------------------------------------------------------
// 10. SQLite Migration v10: endpoint_presets & probe_runs CRUD + secret hygiene
// ---------------------------------------------------------------------------

#[test]
fn sqlite_v10_presets_and_probe_runs_persistence_and_secret_hygiene() {
    let store = Store::open_in_memory().unwrap();

    // 1. Create preset with ephemeral key
    let raw_key = "sk-z8kGcmFwTESTfixtureKEY0000000000000000000000hmlc";
    let saved = store
        .save_endpoint_preset(SaveEndpointPresetInput {
            id: None,
            label: "Jojocode Relay".into(),
            base_url: "https://jojocode.com/v1".into(),
            raw_url_mode: false,
            protocol_hint: Some(ProtocolKind::OpenAiChat),
            vendor_hint: Some("New API".into()),
            auth: EndpointAuth::Ephemeral {
                api_key: raw_key.into(),
            },
        })
        .unwrap();

    assert!(saved.has_key);
    assert_eq!(saved.key_masked.as_deref(), Some("sk-z8kG...hmlc"));
    assert_eq!(mask_api_key(raw_key), "sk-z8kG...hmlc");

    // Verify summary JSON never contains plaintext key
    let summary_json = serde_json::to_string(&saved).unwrap();
    assert!(!summary_json.contains(raw_key));

    // Resolve secret on Rust side
    let secret = store
        .get_endpoint_preset_secret(&saved.id)
        .unwrap()
        .expect("preset should have secret");
    assert_eq!(secret.expose(), raw_key);
    assert_eq!(format!("{secret:?}"), "[REDACTED]");

    // 2. Update preset keeping existing key (`EndpointAuth::Preset`)
    let updated = store
        .save_endpoint_preset(SaveEndpointPresetInput {
            id: Some(saved.id.clone()),
            label: "Jojocode Relay (Pinned)".into(),
            base_url: "https://jojocode.com/v1".into(),
            raw_url_mode: false,
            protocol_hint: Some(ProtocolKind::OpenAiResponses),
            vendor_hint: Some("New API".into()),
            auth: EndpointAuth::Preset {
                preset_id: saved.id.clone(),
            },
        })
        .unwrap();
    assert_eq!(updated.label, "Jojocode Relay (Pinned)");
    assert!(updated.has_key);
    assert_eq!(
        store
            .get_endpoint_preset_secret(&saved.id)
            .unwrap()
            .unwrap()
            .expose(),
        raw_key
    );

    // 3. Clear key with `EndpointAuth::None`
    let cleared = store
        .save_endpoint_preset(SaveEndpointPresetInput {
            id: Some(saved.id.clone()),
            label: "Local Ollama".into(),
            base_url: "http://127.0.0.1:11434/v1".into(),
            raw_url_mode: false,
            protocol_hint: None,
            vendor_hint: Some("Ollama".into()),
            auth: EndpointAuth::None,
        })
        .unwrap();
    assert!(!cleared.has_key);
    assert_eq!(cleared.key_masked, None);
    assert!(store
        .get_endpoint_preset_secret(&saved.id)
        .unwrap()
        .is_none());

    // 4. List & Delete preset
    let presets = store.list_endpoint_presets().unwrap();
    assert_eq!(presets.len(), 1);
    assert!(store.delete_endpoint_preset(&saved.id).unwrap());
    assert!(store.list_endpoint_presets().unwrap().is_empty());
    assert!(store.get_endpoint_preset_secret(&saved.id).is_err());

    // 5. Insert, list, and delete probe runs (no plaintext api_key)
    let run1 = store
        .insert_probe_run(InsertProbeRunInput {
            preset_id: None,
            host: "jojocode.com".into(),
            base_url: "https://jojocode.com/v1".into(),
            protocol: ProtocolKind::OpenAiChat,
            vendor_hint: Some("New API".into()),
            key_masked: Some("sk-z8kG...hmlc".into()),
            models_total: 8,
            models_passed: 7,
            models_failed: 1,
            summary_json: json!({ "passed": 7 }).to_string(),
            ..InsertProbeRunInput::basic("", "", ProtocolKind::OpenAiChat)
        })
        .unwrap();

    let run2 = store
        .insert_probe_run(InsertProbeRunInput {
            preset_id: Some("p-123".into()),
            host: "api.anthropic.com".into(),
            base_url: "https://api.anthropic.com".into(),
            protocol: ProtocolKind::AnthropicMessages,
            vendor_hint: Some("Anthropic".into()),
            key_masked: Some("sk-ant-...9012".into()),
            models_total: 2,
            models_passed: 2,
            models_failed: 0,
            summary_json: json!({ "passed": 2 }).to_string(),
            ..InsertProbeRunInput::basic("", "", ProtocolKind::OpenAiChat)
        })
        .unwrap();

    let runs = store.list_probe_runs(Some(10)).unwrap();
    assert_eq!(runs.len(), 2);
    assert_eq!(runs[0].id, run2.id, "newest run must come first");
    assert_eq!(runs[1].id, run1.id);

    let limited = store.list_probe_runs(Some(1)).unwrap();
    assert_eq!(limited.len(), 1);

    assert!(store.delete_probe_run(&run1.id).unwrap());
    assert_eq!(store.list_probe_runs(None).unwrap().len(), 1);
}

#[tokio::test]
async fn empty_models_endpoint_falls_back_to_candidate_models_gracefully() {
    let base =
        spawn_mock(Router::new().route("/v1/models", get(|| async { StatusCode::NOT_FOUND })))
            .await;

    let http = build_tester_http_client().unwrap();
    let detected = detect_endpoint(
        &http,
        DetectEndpointRequest {
            base_url: format!("{base}/v1"),
            raw_url_mode: false,
            secret: Some(SecretString::new("sk-emptyModels1234567890")),
            protocol_hint: Some(ProtocolKind::OpenAiChat),
            vendor_hint: None,
            candidate_models: vec!["gpt-5".into(), "claude-sonnet-4-5".into()],
            client_identity: None,
        },
    )
    .await
    .unwrap();

    let ids: Vec<&str> = detected.models.iter().map(|m| m.id.as_str()).collect();
    assert_eq!(ids, vec!["gpt-5", "claude-sonnet-4-5"]);
    assert!(!detected.warnings.is_empty());
}

#[tokio::test]
async fn gemini_query_key_fallback_reqwest_error_never_leaks_encoded_or_raw_key() {
    let tricky_key = "AIzaSy+Test/Key=1234567890abcdef";
    let base = spawn_mock(
        Router::new()
            .route(
                "/v1beta/models",
                get(|Query(params): Query<HashMap<String, String>>| async move {
                    if !params.contains_key("key") {
                        return (
                            StatusCode::UNAUTHORIZED,
                            Json(json!({ "error": { "message": "use query key" } })),
                        )
                            .into_response();
                    }
                    // Trigger a reqwest::Error whose embedded URL contains `?key=<percent-encoded>`
                    let mut resp = Response::new(Body::empty());
                    *resp.status_mut() = StatusCode::FOUND;
                    resp.headers_mut().insert(
                        header::LOCATION,
                        HeaderValue::from_static("http://evil.invalid/leak"),
                    );
                    resp
                }),
            )
            .route(
                "/v1beta/models/{model_action}",
                post(|Query(params): Query<HashMap<String, String>>| async move {
                    if !params.contains_key("key") {
                        return (
                            StatusCode::FORBIDDEN,
                            Json(json!({ "error": { "message": "header disabled" } })),
                        )
                            .into_response();
                    }
                    let mut resp = Response::new(Body::empty());
                    *resp.status_mut() = StatusCode::FOUND;
                    resp.headers_mut().insert(
                        header::LOCATION,
                        HeaderValue::from_static("http://evil.invalid/leak"),
                    );
                    resp
                }),
            ),
    )
    .await;

    let assert_clean = |ctx: &str, text: &str| {
        assert!(!text.contains(tricky_key), "{ctx} leaked raw key: {text}");
        assert!(
            !text.contains("AIzaSy%2BTest%2FKey%3D"),
            "{ctx} leaked percent-encoded key: {text}"
        );
        assert!(
            !text.to_ascii_lowercase().contains("?key=")
                && !text.to_ascii_lowercase().contains("&key="),
            "{ctx} leaked query key param: {text}"
        );
    };

    let http = build_tester_http_client().unwrap();
    let (_tx, cancel) = watch::channel(false);

    // 1. detect_endpoint Gemini `?key=` retry reqwest::Error
    let detected = detect_endpoint(
        &http,
        DetectEndpointRequest {
            base_url: base.clone(),
            raw_url_mode: false,
            secret: Some(SecretString::new(tricky_key)),
            protocol_hint: Some(ProtocolKind::GeminiNative),
            vendor_hint: Some("Google Gemini".into()),
            candidate_models: vec![],
            client_identity: None,
        },
    )
    .await
    .unwrap();
    for p in &detected.protocols {
        assert_clean("detect endpoint_url", &p.endpoint_url);
        if let Some(d) = &p.detail {
            assert_clean("detect detail", d);
        }
    }

    // 2. probe_model Gemini `?key=` retry reqwest::Error
    let probe = probe_model(
        &http,
        &ProbeModelRequest {
            base_url: base.clone(),
            raw_url_mode: false,
            secret: Some(SecretString::new(tricky_key)),
            protocol: ProtocolKind::GeminiNative,
            model_id: "gemini-2.5-pro".into(),
            profile: ProbeProfile::Ping,
            custom_prompt: None,
            language: "en".into(),
            client_identity: None,
        },
        cancel.clone(),
    )
    .await;
    assert_eq!(probe.status, ProbeModelStatus::Failed);
    assert_eq!(
        probe.error_category,
        Some(ProbeErrorCategory::RedirectBlocked)
    );
    assert_clean(
        "probe error_detail",
        probe.error_detail.as_deref().unwrap_or(""),
    );

    // 3. run_active_probes Gemini `?key=` retry reqwest::Error
    let outcomes = run_active_probes(
        &http,
        &base,
        false,
        Some(&SecretString::new(tricky_key)),
        None,
        ProtocolKind::GeminiNative,
        "gemini-2.5-pro",
        &[CapabilityKey::Vision],
        cancel,
    )
    .await;
    assert_eq!(outcomes.len(), 1);
    assert!(!outcomes[0].passed);
    assert_clean(
        "active probe detail",
        outcomes[0].detail.as_deref().unwrap_or(""),
    );
}

#[tokio::test]
async fn probe_captures_complete_sanitized_request_and_response_payloads() {
    let secret_key = "sk-ant-superSecretPlaintextKey998877";
    let base = spawn_mock(Router::new().route(
        "/v1/messages",
        post(|| async {
            let body = json!({
                "id": "msg_011ChmJKzy1Dq7PTSANc7eSz",
                "type": "message",
                "role": "assistant",
                "model": "claude-opus-5-5",
                "content": [
                    {
                        "type": "thinking",
                        "thinking": "",
                        "signature": "CAQSggcKEAgUGAI4AUII"
                    },
                    {
                        "type": "text",
                        "text": "I am Claude Opus."
                    }
                ],
                "usage": { "input_tokens": 12, "output_tokens": 8 }
            });
            (StatusCode::OK, Json(body))
        }),
    ))
    .await;

    let http = build_tester_http_client().unwrap();
    let (_tx, cancel) = watch::channel(false);

    let res = probe_model(
        &http,
        &ProbeModelRequest {
            base_url: base.clone(),
            raw_url_mode: false,
            secret: Some(SecretString::new(secret_key)),
            protocol: ProtocolKind::AnthropicMessages,
            model_id: "claude-opus-5-5".into(),
            profile: ProbeProfile::Identity,
            custom_prompt: None,
            language: "en".into(),
            client_identity: None,
        },
        cancel,
    )
    .await;

    assert_eq!(res.status, ProbeModelStatus::Passed);
    assert!(
        res.request_url
            .as_deref()
            .unwrap_or("")
            .ends_with("/v1/messages"),
        "expected request_url, got {:?}",
        res.request_url
    );
    let x_api_key = res
        .request_headers
        .get("x-api-key")
        .cloned()
        .unwrap_or_default();
    assert!(!x_api_key.is_empty());
    assert!(
        !x_api_key.contains(secret_key),
        "request_headers leaked plaintext secret!"
    );
    let req_body = res.request_body.as_deref().unwrap_or("");
    assert!(req_body.contains("\"model\": \"claude-opus-5-5\""));
    let resp_body = res.response_body.as_deref().unwrap_or("");
    assert!(resp_body.contains("msg_011ChmJKzy1Dq7PTSANc7eSz"));
    assert!(resp_body.contains("CAQSggcKEAgUGAI4AUII"));
    assert!(!resp_body.contains(secret_key));
}

#[tokio::test]
async fn http_200_coding_cli_soft_block_is_marked_failed_without_fake_tps_or_active_probes() {
    let call_count = Arc::new(AtomicUsize::new(0));
    let seen_ua = Arc::new(tokio::sync::Mutex::new(String::new()));

    let cc = call_count.clone();
    let ua_store = seen_ua.clone();
    let base = spawn_mock(Router::new().route(
        "/v1/chat/completions",
        post(move |headers: HeaderMap| {
            let cc = cc.clone();
            let ua_store = ua_store.clone();
            async move {
                cc.fetch_add(1, Ordering::SeqCst);
                if let Some(ua) = headers.get(header::USER_AGENT).and_then(|v| v.to_str().ok()) {
                    *ua_store.lock().await = ua.to_string();
                }
                Json(json!({
                    "id": "chatcmpl-freeblock000",
                    "object": "chat.completion",
                    "created": 1750000000,
                    "model": "notice",
                    "choices": [{
                        "index": 0,
                        "message": {
                            "role": "assistant",
                            "content": "本站仅限主流 Coding 客户端/CLI 使用，支持：Codex、Claude Code、OpenCode、Magpie、DeepSeek Harness、ZCode、Pi、Oh My Pi。当前客户端不支持。"
                        },
                        "finish_reason": "stop"
                    }],
                    "usage": {
                        "prompt_tokens": 24,
                        "completion_tokens": 230,
                        "total_tokens": 254
                    }
                }))
            }
        }),
    ))
    .await;

    let http = build_tester_http_client().unwrap();
    let (_tx, cancel) = watch::channel(false);

    struct NoopObs;
    impl ProbeProgressObserver for NoopObs {
        fn on_progress(&self, _progress: TesterProbeProgress) {}
    }

    let results = run_probe_batch(
        &http,
        BatchProbeOptions {
            run_id: "run-soft-block".into(),
            base_url: base,
            raw_url_mode: false,
            secret: Some(SecretString::new("sk-test-softblock-1234567890")),
            protocol: ProtocolKind::OpenAiChat,
            models: vec!["claude-sonnet-4-5".into()],
            profile: ProbeProfile::Deep,
            custom_prompt: None,
            concurrency: 2,
            language: "zh-CN".into(),
            client_identity: None,
            // Even when Deep active probes are requested, a soft-blocked model must NOT trigger them
            active_capabilities: vec![CapabilityKey::Tools, CapabilityKey::StructuredOutput],
        },
        cancel,
        Arc::new(NoopObs),
    )
    .await;

    assert_eq!(results.len(), 1);
    let res = &results[0];
    assert_eq!(res.status, ProbeModelStatus::Failed);
    assert_eq!(res.http_status, Some(200));
    assert_eq!(
        res.error_category,
        Some(ProbeErrorCategory::ClientRestricted)
    );
    assert_eq!(res.returned_model.as_deref(), Some("notice"));
    assert!(res.model_mismatch);
    assert_eq!(res.tokens_per_sec, None, "must not compute fake tok/s");
    assert_eq!(res.ttft_ms, None);
    assert!(res.active_probes.is_empty());
    assert!(res
        .error_detail
        .as_deref()
        .unwrap_or("")
        .contains("当前客户端不支持"));
    assert!(res
        .request_headers
        .get("user-agent")
        .is_some_and(|ua| ua.starts_with("ModelProbe/")));
    assert!(
        seen_ua.lock().await.starts_with("ModelProbe/"),
        "expected transparent ModelProbe/<version> User-Agent on the wire"
    );
    assert_eq!(
        call_count.load(Ordering::SeqCst),
        1,
        "must not fire extra retries or active capability micro-probes on soft-block"
    );
}

#[tokio::test]
async fn client_identity_override_replaces_the_user_agent_on_the_wire() {
    let seen_ua = Arc::new(tokio::sync::Mutex::new(String::new()));

    let ua_store = seen_ua.clone();
    let base = spawn_mock(Router::new().route(
        "/v1/chat/completions",
        post(move |headers: HeaderMap| {
            let ua_store = ua_store.clone();
            async move {
                if let Some(ua) = headers
                    .get(header::USER_AGENT)
                    .and_then(|v| v.to_str().ok())
                {
                    *ua_store.lock().await = ua.to_string();
                }
                Json(json!({
                    "id": "chatcmpl-spoof000",
                    "object": "chat.completion",
                    "created": 1750000000,
                    "model": "claude-sonnet-4-5",
                    "choices": [{
                        "index": 0,
                        "message": {
                            "role": "assistant",
                            "content": "Hello from a whitelisted relay."
                        },
                        "finish_reason": "stop"
                    }],
                    "usage": {
                        "prompt_tokens": 12,
                        "completion_tokens": 8,
                        "total_tokens": 20
                    }
                }))
            }
        }),
    ))
    .await;

    let http = build_tester_http_client().unwrap();
    let (_tx, cancel) = watch::channel(false);

    struct NoopObs;
    impl ProbeProgressObserver for NoopObs {
        fn on_progress(&self, _progress: TesterProbeProgress) {}
    }

    let results = run_probe_batch(
        &http,
        BatchProbeOptions {
            run_id: "run-spoof".into(),
            base_url: base,
            raw_url_mode: false,
            secret: Some(SecretString::new("sk-test-spoof-1234567890abcdef")),
            protocol: ProtocolKind::OpenAiChat,
            models: vec!["claude-sonnet-4-5".into()],
            profile: ProbeProfile::Identity,
            custom_prompt: None,
            concurrency: 1,
            language: "en".into(),
            client_identity: Some("claude-cli/2.1.337".into()),
            active_capabilities: vec![],
        },
        cancel,
        Arc::new(NoopObs),
    )
    .await;

    assert_eq!(results.len(), 1);
    let res = &results[0];
    assert_eq!(res.status, ProbeModelStatus::Passed);
    assert_eq!(
        seen_ua.lock().await.as_str(),
        "claude-cli/2.1.337",
        "wire User-Agent must be the spoofed client identity"
    );
    assert!(
        res.request_headers
            .get("user-agent")
            .is_some_and(|ua| ua == "claude-cli/2.1.337"),
        "inspector request_headers must display the spoofed UA"
    );
}

#[tokio::test]
async fn probes_and_generates_images_and_tts_across_openai_and_gemini() {
    // Valid ID3v2 + MP3 audio bytes
    let mp3_bytes: Vec<u8> =
        [b"ID3\x04\x00\x00\x00\x00\x00\x00".as_slice(), &[0x55u8; 64]].concat();
    let mp3_for_route = mp3_bytes.clone();

    let base = spawn_mock(
        Router::new()
            .route(
                "/v1/images/generations",
                post(|headers: HeaderMap, Json(body): Json<Value>| async move {
                    let auth = headers
                        .get(header::AUTHORIZATION)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    if auth != "Bearer sk-media-secret-key123456" {
                        return (
                            StatusCode::UNAUTHORIZED,
                            Json(json!({ "error": { "message": "invalid key" } })),
                        )
                            .into_response();
                    }
                    let model = body["model"].as_str().unwrap_or("");
                    if model == "dall-e-3-html-fake" {
                        return (
                            StatusCode::OK,
                            [(header::CONTENT_TYPE, "text/html")],
                            "<!DOCTYPE html><html><body>Fake 200 Login Page</body></html>",
                        )
                            .into_response();
                    }
                    (
                        StatusCode::OK,
                        Json(json!({
                            "created": 1700000000,
                            "data": [{
                                "b64_json": RED_16X16_PNG_BASE64,
                                "revised_prompt": "A crisp red 16x16 icon"
                            }]
                        })),
                    )
                        .into_response()
                }),
            )
            .route(
                "/v1/audio/speech",
                post(move |headers: HeaderMap, Json(body): Json<Value>| {
                    let audio = mp3_for_route.clone();
                    async move {
                        let auth = headers
                            .get(header::AUTHORIZATION)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        if auth != "Bearer sk-media-secret-key123456" {
                            return (
                                StatusCode::UNAUTHORIZED,
                                Json(json!({ "error": { "message": "invalid key" } })),
                            )
                                .into_response();
                        }
                        if body["model"].as_str() == Some("tts-1-fake-html") {
                            return (
                                StatusCode::OK,
                                [(header::CONTENT_TYPE, "text/html")],
                                "<html><body>Gateway Error</body></html>",
                            )
                                .into_response();
                        }
                        (
                            StatusCode::OK,
                            [(header::CONTENT_TYPE, "audio/mpeg")],
                            Bytes::from(audio),
                        )
                            .into_response()
                    }
                }),
            )
            .route(
                "/v1beta/models/gemini-2.5-flash-preview-tts:generateContent",
                post(|Json(_body): Json<Value>| async move {
                    // 320 bytes of raw 16-bit PCM encoded in base64 ("AAAA...")
                    let pcm_b64 = "A".repeat(428);
                    (
                        StatusCode::OK,
                        Json(json!({
                            "candidates": [{
                                "content": {
                                    "parts": [{
                                        "inlineData": {
                                            "mimeType": "audio/L16;codec=pcm;rate=24000",
                                            "data": pcm_b64
                                        }
                                    }]
                                }
                            }]
                        })),
                    )
                }),
            ),
    )
    .await;

    let http = build_tester_http_client().unwrap();
    let (_tx, cancel) = watch::channel(false);
    let secret = Some(SecretString::new("sk-media-secret-key123456"));

    // 1. Image Generation Probe (`gpt-image-1`) — even when endpoint protocol is AnthropicMessages,
    //    `/v1/images/generations` authenticates via Bearer and verifies PNG 16x16 dimensions.
    let img_probe = probe_model(
        &http,
        &ProbeModelRequest {
            base_url: base.clone(),
            raw_url_mode: false,
            secret: secret.clone(),
            protocol: ProtocolKind::AnthropicMessages,
            model_id: "gpt-image-1".into(),
            profile: ProbeProfile::Identity,
            custom_prompt: None,
            language: "en".into(),
            client_identity: None,
        },
        cancel.clone(),
    )
    .await;
    assert_eq!(img_probe.status, ProbeModelStatus::Passed);
    assert!(
        img_probe
            .reply_preview
            .as_deref()
            .unwrap_or("")
            .contains("PNG 16×16"),
        "expected PNG 16x16 preview, got {:?}",
        img_probe.reply_preview
    );
    assert!(
        !img_probe
            .response_body
            .as_deref()
            .unwrap_or("")
            .contains("sk-media-secret"),
        "response_body must never leak secret"
    );

    // 2. Interactive Image Generation (`generate_image`) returns verified data URI
    let gen_img = generate_image(
        &http,
        GenerateImageRequest {
            base_url: base.clone(),
            raw_url_mode: false,
            secret: secret.clone(),
            protocol: ProtocolKind::OpenAiChat,
            model_id: "gpt-image-1".into(),
            prompt: "Red icon".into(),
            size: Some("1024x1024".into()),
            client_identity: None,
        },
        cancel.clone(),
    )
    .await
    .expect("generate_image succeeds");
    assert_eq!(gen_img.format, "PNG");
    assert_eq!(gen_img.width, Some(16));
    assert_eq!(gen_img.height, Some(16));
    assert!(gen_img.data_uri.starts_with("data:image/png;base64,"));
    assert_eq!(
        gen_img.revised_prompt.as_deref(),
        Some("A crisp red 16x16 icon")
    );

    // 3. Fake HTTP 200 HTML on image endpoint is caught as NonJsonHtml
    let fake_img = probe_model(
        &http,
        &ProbeModelRequest {
            base_url: base.clone(),
            raw_url_mode: false,
            secret: secret.clone(),
            protocol: ProtocolKind::OpenAiChat,
            model_id: "dall-e-3-html-fake".into(),
            profile: ProbeProfile::Identity,
            custom_prompt: None,
            language: "en".into(),
            client_identity: None,
        },
        cancel.clone(),
    )
    .await;
    assert_eq!(fake_img.status, ProbeModelStatus::Failed);
    assert_eq!(
        fake_img.error_category,
        Some(ProbeErrorCategory::NonJsonHtml)
    );

    // 4. OpenAI TTS Probe (`tts-1`) verifies MP3 magic header & measures TTFT
    let tts_probe = probe_model(
        &http,
        &ProbeModelRequest {
            base_url: base.clone(),
            raw_url_mode: false,
            secret: secret.clone(),
            protocol: ProtocolKind::OpenAiChat,
            model_id: "tts-1".into(),
            profile: ProbeProfile::Identity,
            custom_prompt: None,
            language: "zh-CN".into(),
            client_identity: None,
        },
        cancel.clone(),
    )
    .await;
    assert_eq!(tts_probe.status, ProbeModelStatus::Passed);
    assert!(tts_probe.ttft_ms.is_some());
    assert!(
        tts_probe
            .reply_preview
            .as_deref()
            .unwrap_or("")
            .contains("MP3"),
        "expected MP3 preview, got {:?}",
        tts_probe.reply_preview
    );

    // 5. Gemini Native TTS (`generate_speech`) wraps raw `audio/L16` PCM into playable WAV
    let gem_speech = generate_speech(
        &http,
        GenerateSpeechRequest {
            base_url: base.clone(),
            raw_url_mode: false,
            secret: Some(SecretString::new("AIzaSyDummyGeminiTestKey123456")),
            protocol: ProtocolKind::GeminiNative,
            model_id: "gemini-2.5-flash-preview-tts".into(),
            input: "Hello Gemini voice".into(),
            voice: None,
            response_format: Some(TtsOutputFormat::Wav),
            speed: None,
            client_identity: None,
        },
        cancel,
    )
    .await
    .expect("Gemini TTS speech synthesis succeeds");
    assert_eq!(gem_speech.format, "WAV");
    assert_eq!(gem_speech.mime_type, "audio/wav");
    assert_eq!(gem_speech.voice_used, "Kore");
    assert!(gem_speech.data_uri.starts_with("data:audio/wav;base64,"));
}

#[tokio::test]
async fn gemini_thinking_probe_uses_generous_budget_retries_and_classifies_max_tokens() {
    use std::sync::{Arc, Mutex};

    let seen_bodies: Arc<Mutex<Vec<serde_json::Value>>> = Arc::new(Mutex::new(Vec::new()));
    let seen_clone = Arc::clone(&seen_bodies);

    let app = Router::new().route(
        "/v1beta/models/{model_action}",
        post(move |axum::extract::Path(model_action): axum::extract::Path<String>, body: String| {
            let seen = Arc::clone(&seen_clone);
            async move {
                let parsed: serde_json::Value =
                    serde_json::from_str(&body).unwrap_or_else(|_| serde_json::json!({}));
                seen.lock().unwrap().push(parsed.clone());

                if model_action.starts_with("gemini-4-hydrogen") {
                    // 1) Simulate a proxy rejecting thinkingLevel with 400 -> must retry without thinkingConfig
                    if parsed.pointer("/generationConfig/thinkingConfig").is_some() {
                        return (
                            StatusCode::BAD_REQUEST,
                            [(header::CONTENT_TYPE, "application/json")],
                            r#"{"error":{"code":400,"message":"Unknown name \"thinkingLevel\" in thinkingConfig"}}"#
                                .to_string(),
                        );
                    }
                    // 2) Exhaust the initial output limit.
                    if parsed.pointer("/generationConfig/maxOutputTokens") == Some(&json!(4096)) {
                        return (
                            StatusCode::OK,
                            [(header::CONTENT_TYPE, "text/event-stream")],
                            "data: {\"modelVersion\":\"gemini-4-hydrogen\",\"candidates\":[{\"index\":0,\"content\":{\"role\":\"model\",\"parts\":[{\"text\":\"\"}]},\"finishReason\":\"MAX_TOKENS\"}],\"usageMetadata\":{\"promptTokenCount\":20,\"thoughtsTokenCount\":4096,\"totalTokenCount\":4116}}\n\n".to_string(),
                        );
                    }
                    // 3) Succeeds with an increased, finite limit
                    return (
                        StatusCode::OK,
                        [(header::CONTENT_TYPE, "text/event-stream")],
                        "data: {\"modelVersion\":\"gemini-4-hydrogen\",\"candidates\":[{\"index\":0,\"content\":{\"role\":\"model\",\"parts\":[{\"text\":\"9.9 更大。\"}]},\"finishReason\":\"STOP\"}],\"usageMetadata\":{\"promptTokenCount\":20,\"candidatesTokenCount\":8,\"thoughtsTokenCount\":120,\"totalTokenCount\":148}}\n\n".to_string(),
                    );
                }

                // Always return MAX_TOKENS with empty text to verify accurate error classification
                (
                    StatusCode::OK,
                    [(header::CONTENT_TYPE, "text/event-stream")],
                    "data: {\"modelVersion\":\"gemini-4-neon\",\"candidates\":[{\"index\":0,\"content\":{\"role\":\"model\",\"parts\":[{\"text\":\"\"}]},\"finishReason\":\"MAX_TOKENS\"}],\"usageMetadata\":{\"promptTokenCount\":18,\"thoughtsTokenCount\":256,\"totalTokenCount\":274}}\n\n".to_string(),
                )
            }
        }),
    );

    let base = spawn_mock(app).await;
    let http = build_tester_http_client().unwrap();
    let (_tx, cancel) = watch::channel(false);

    // Case 1: Gemini 4 thinking probe retries past thinkingConfig 400 and MAX_TOKENS 200 to pass
    let ok_res = probe_model(
        &http,
        &ProbeModelRequest {
            base_url: base.clone(),
            raw_url_mode: false,
            secret: Some(SecretString::new(
                "AQ.Ab8RN6TestFixtureKey1234567890abcdefghijk",
            )),
            protocol: ProtocolKind::GeminiNative,
            model_id: "gemini-4-hydrogen".into(),
            profile: ProbeProfile::Identity,
            custom_prompt: None,
            language: "zh-CN".into(),
            client_identity: None,
        },
        cancel.clone(),
    )
    .await;
    assert_eq!(ok_res.status, ProbeModelStatus::Passed);
    assert_eq!(ok_res.returned_model.as_deref(), Some("gemini-4-hydrogen"));
    assert_eq!(ok_res.input_tokens, Some(20));
    assert_eq!(ok_res.output_tokens, Some(128)); // 8 candidates + 120 thoughts
    assert!(
        ok_res
            .reply_preview
            .as_deref()
            .unwrap_or("")
            .contains("9.9"),
        "expected reply preview, got {:?}",
        ok_res.reply_preview
    );
    {
        let bodies = seen_bodies.lock().unwrap();
        assert_eq!(bodies.len(), 3);
        assert_eq!(
            bodies[0].pointer("/generationConfig/maxOutputTokens"),
            Some(&serde_json::json!(4096))
        );
        assert_eq!(
            bodies[0].pointer("/generationConfig/thinkingConfig/thinkingLevel"),
            Some(&serde_json::json!("LOW"))
        );
        assert!(bodies[1]
            .pointer("/generationConfig/thinkingConfig")
            .is_none());
        assert_eq!(
            bodies[2].pointer("/generationConfig/maxOutputTokens"),
            Some(&json!(8192))
        );
        let previous = ok_res.retry_usage.as_ref().unwrap();
        assert_eq!(previous.count, 2);
        assert_eq!(previous.input_tokens, Some(20));
        assert_eq!(previous.output_tokens, Some(4096));
    }

    // Case 2: Persistent MAX_TOKENS empty text is classified as ParamOrProtocolMismatch, NOT UpstreamError
    let fail_res = probe_model(
        &http,
        &ProbeModelRequest {
            base_url: base,
            raw_url_mode: false,
            secret: Some(SecretString::new(
                "AQ.Ab8RN6TestFixtureKey1234567890abcdefghijk",
            )),
            protocol: ProtocolKind::GeminiNative,
            model_id: "gemini-4-neon".into(),
            profile: ProbeProfile::Identity,
            custom_prompt: None,
            language: "zh-CN".into(),
            client_identity: None,
        },
        cancel,
    )
    .await;
    assert_eq!(fail_res.status, ProbeModelStatus::Failed);
    assert_eq!(fail_res.http_status, Some(200));
    assert_eq!(
        fail_res.error_category,
        Some(ProbeErrorCategory::ParamOrProtocolMismatch)
    );
    assert_eq!(fail_res.input_tokens, Some(18));
    assert_eq!(fail_res.output_tokens, Some(256));
    assert_eq!(fail_res.retry_usage.as_ref().unwrap().count, 1);
    assert_eq!(fail_res.retry_usage.unwrap().output_tokens, Some(256));
    assert_eq!(seen_bodies.lock().unwrap().len(), 5);
    assert_eq!(fail_res.returned_model.as_deref(), Some("gemini-4-neon"));
    assert!(
        fail_res
            .error_detail
            .as_deref()
            .unwrap_or("")
            .contains("MAX_TOKENS"),
        "expected MAX_TOKENS detail, got {:?}",
        fail_res.error_detail
    );
}

#[tokio::test]
async fn discovery_does_not_wait_for_billing_and_uses_final_protocol_as_fallback() {
    let hits = Arc::new(AtomicUsize::new(0));
    let counter = hits.clone();
    let base = spawn_mock(
        Router::new()
            .route(
                "/v1/models",
                get(|| async {
                    Json(json!({"data":[
                        {"id":"responses", "supported_endpoint_types":["openai-response"]},
                        {"id":"unspecified"},
                        {"id":"messages", "supported_endpoint_types":["anthropic"]}
                    ]}))
                }),
            )
            .route(
                "/v1/dashboard/billing/subscription",
                get(move || {
                    counter.fetch_add(1, Ordering::SeqCst);
                    async { Json(json!({"hard_limit_usd":5.0})) }
                }),
            )
            .route(
                "/v1/dashboard/billing/usage",
                get(|| async { Json(json!({"total_usage":200.0})) }),
            ),
    )
    .await;
    let (detected, balance) = discover_endpoint(
        &build_tester_http_client().unwrap(),
        DetectEndpointRequest {
            base_url: base,
            raw_url_mode: false,
            secret: Some(SecretString::new("local-fixture")),
            protocol_hint: None,
            vendor_hint: None,
            candidate_models: vec![],
            client_identity: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(detected.preferred_protocol, ProtocolKind::OpenAiResponses);
    assert_eq!(
        detected.model_protocol_overrides(),
        HashMap::from([("messages".to_string(), ProtocolKind::AnthropicMessages)])
    );
    assert_eq!(hits.load(Ordering::SeqCst), 0);
    assert!(detected.balance.is_none());
    assert_eq!(balance.await.unwrap().remaining_usd, Some(3.0));
    assert_eq!(hits.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn stop_with_thoughts_is_not_a_budget_retry_and_incomplete_is_not_a_pass() {
    let hits = Arc::new(AtomicUsize::new(0));
    let counter = hits.clone();
    let base = spawn_mock(Router::new()
        .route("/v1beta/models/{model_action}",post(move || {
            counter.fetch_add(1,Ordering::SeqCst);
            async { Json(json!({"candidates":[{"content":{"parts":[]},"finishReason":"STOP"}],"usageMetadata":{"thoughtsTokenCount":15}})) }
        }))
        .route("/v1/responses",post(|| async {
            sse_response(vec![r#"data: {"type":"response.output_text.delta","delta":"partial"}

"#, r#"data: {"type":"response.incomplete","response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"usage":{"output_tokens":16}}}

"#])
        }))
    ).await;
    let http = build_tester_http_client().unwrap();
    let (_tx, cancel) = watch::channel(false);
    let mut req = ProbeModelRequest {
        base_url: base,
        raw_url_mode: false,
        secret: None,
        protocol: ProtocolKind::GeminiNative,
        model_id: "gemini-3-pro".into(),
        profile: ProbeProfile::Ping,
        custom_prompt: None,
        language: "en".into(),
        client_identity: None,
    };
    let stopped = probe_model(&http, &req, cancel.clone()).await;
    assert_eq!(stopped.status, ProbeModelStatus::Failed);
    assert_eq!(stopped.output_tokens, Some(15));
    assert!(stopped.retry_usage.is_none());
    assert!(!stopped.error_detail.unwrap().contains("MAX_TOKENS"));
    assert_eq!(hits.load(Ordering::SeqCst), 1);
    req.protocol = ProtocolKind::OpenAiResponses;
    req.model_id = "responses".into();
    let incomplete = probe_model(&http, &req, cancel).await;
    assert_eq!(incomplete.status, ProbeModelStatus::Failed);
    assert!(incomplete.error_detail.unwrap().contains("incomplete"));
    assert_eq!(incomplete.output_tokens, Some(16));
}

#[tokio::test]
async fn responses_discovery_reuses_the_chat_directory_and_honours_fallback_metadata() {
    let hits = Arc::new(AtomicUsize::new(0));
    let count = hits.clone();
    let base = spawn_mock(Router::new()
        .route("/v1/models", get(move |headers: HeaderMap| {
            count.fetch_add(1, Ordering::SeqCst);
            async move {
                if headers.contains_key("anthropic-version") {
                    Json(json!({"data":[{"id":"native-only","supported_endpoint_types":["gemini"]}]})).into_response()
                } else {
                    StatusCode::NOT_FOUND.into_response()
                }
            }
        }))
        .route("/v1beta/models", get(||async {StatusCode::NOT_FOUND}))
    ).await;
    let endpoint = detect_endpoint(
        &build_tester_http_client().unwrap(),
        DetectEndpointRequest {
            base_url: base,
            raw_url_mode: false,
            secret: None,
            protocol_hint: Some(ProtocolKind::OpenAiResponses),
            vendor_hint: None,
            candidate_models: vec![],
            client_identity: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(hits.load(Ordering::SeqCst), 2);
    assert_eq!(endpoint.preferred_protocol, ProtocolKind::GeminiNative);
    assert!(endpoint
        .protocols
        .iter()
        .any(|p| p.protocol == ProtocolKind::GeminiNative
            && p.status == ProtocolDetectionStatus::Verified));
}
