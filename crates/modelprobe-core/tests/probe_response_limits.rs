//! Probe and live-chat decoding must agree on the response limit. Only the
//! archived HTTP preview has the smaller 64 KiB limit.

use axum::{http::header, routing::post, Router};
use modelprobe_core::tester::{
    build_tester_http_client, chat_stream, probe_model, protocols::MAX_STREAM_BUFFER_BYTES,
    ChatMessage, ChatRole, ChatStreamEvent, ChatStreamRequest, ProbeErrorCategory,
    ProbeModelRequest, ProbeModelResult, ProbeModelStatus, ProbeProfile, ProtocolKind,
};
use serde_json::json;
use tokio::sync::watch;

async fn probe_and_chat(
    content_type: &'static str,
    body: String,
) -> (ProbeModelResult, Vec<ChatStreamEvent>) {
    let router = Router::new().route(
        "/v1/chat/completions",
        post(move || async move { ([(header::CONTENT_TYPE, content_type)], body) }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base_url = format!("http://{}/v1", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

    let http = build_tester_http_client().unwrap();
    let (_tx, cancel) = watch::channel(false);
    let probe = probe_model(
        &http,
        &ProbeModelRequest {
            base_url: base_url.clone(),
            raw_url_mode: false,
            secret: None,
            protocol: ProtocolKind::OpenAiChat,
            model_id: "chat-model".into(),
            profile: ProbeProfile::Ping,
            custom_prompt: None,
            language: "en".into(),
            client_identity: None,
        },
        cancel.clone(),
    )
    .await;
    let mut events = Vec::new();
    chat_stream(
        &http,
        ChatStreamRequest {
            base_url,
            raw_url_mode: false,
            secret: None,
            protocol: ProtocolKind::OpenAiChat,
            model: "chat-model".into(),
            messages: vec![ChatMessage {
                role: ChatRole::User,
                content: "Ping".into(),
            }],
            temperature: None,
            max_tokens: None,
            enable_reasoning: false,
            reasoning_effort: None,
            client_identity: None,
        },
        cancel,
        |event| events.push(event),
    )
    .await;
    (probe, events)
}

fn assert_success(probe: &ProbeModelResult, events: &[ChatStreamEvent]) {
    assert_eq!(
        probe.status,
        ProbeModelStatus::Passed,
        "{:?}",
        probe.error_detail
    );
    assert_eq!(probe.full_reply.as_deref(), Some("OK"));
    assert_eq!(probe.response_body.as_ref().unwrap().len(), 64 * 1024);
    assert!(matches!(events, [
        ChatStreamEvent::Delta { text,.. }, ChatStreamEvent::Done { .. }
    ] if text == "OK"));
}

fn assert_failure(probe: &ProbeModelResult, events: &[ChatStreamEvent], reason: &str) {
    assert_eq!(probe.status, ProbeModelStatus::Failed);
    assert_eq!(
        probe.error_category,
        Some(ProbeErrorCategory::UpstreamError)
    );
    assert!(probe.error_detail.as_deref().unwrap().contains(reason));
    assert!(matches!(events.last(), Some(ChatStreamEvent::Error {
        error_category: ProbeErrorCategory::UpstreamError, message, ..
    }) if message.contains(reason)));
    assert!(!events
        .iter()
        .any(|e| matches!(e, ChatStreamEvent::Done { .. })));
}

#[tokio::test]
async fn decode_buffered_json_up_to_the_limit_but_only_archive_the_preview() {
    let mut body = json!({
        "metadata":"X".repeat(70_000),
        "choices":[{"message":{"content":"OK"}}]
    })
    .to_string();
    body.push_str(&" ".repeat(MAX_STREAM_BUFFER_BYTES - body.len()));
    let (probe, events) = probe_and_chat("application/json", body.clone()).await;
    assert_success(&probe, &events);

    body.push(' ');
    let (probe, events) = probe_and_chat("application/json", body).await;
    assert_failure(&probe, &events, "maximum size limit");
}

#[tokio::test]
async fn long_sse_line_can_complete_without_a_done_sentinel_or_trailing_newline() {
    let frame = json!({
        "metadata":"X".repeat(300_000),
        "choices":[{"delta":{"content":"OK"}}]
    });
    let body = format!("data: {frame}");
    let (probe, events) = probe_and_chat("text/event-stream", body).await;
    assert_success(&probe, &events);
}

#[tokio::test]
async fn early_text_cannot_hide_an_oversize_or_cut_off_stream() {
    let first = "data: {\"choices\":[{\"delta\":{\"content\":\"OK\"}}]}\n\n";
    let oversized = format!("{first}{}data: [DONE]\n\n", ": keep-alive\n".repeat(81_000));
    let (probe, events) = probe_and_chat("text/event-stream", oversized).await;
    assert_failure(&probe, &events, "maximum size limit");

    let truncated = format!("{first}data: {{\"choices\":[");
    let (probe, events) = probe_and_chat("text/event-stream", truncated).await;
    assert_failure(&probe, &events, "truncated SSE");
}
