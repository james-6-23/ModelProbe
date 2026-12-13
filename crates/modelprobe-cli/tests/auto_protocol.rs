//! Exercise CLI discovery, request routing and the JSON report on loopback.

use std::time::Duration;

use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::process::Command;
use tokio::time::timeout;

async fn probe(models: Value, extra_args: &[&str]) -> Value {
    // Each route echoes the requested model and a route-specific marker. This
    // checks the protocol actually used on the wire as well as the report.
    let app = Router::new()
        .route(
            "/v1/models",
            get(|| async move { Json(json!({"data": models})) }),
        )
        .route(
            "/v1/chat/completions",
            post(|Json(body): Json<Value>| async move {
                Json(json!({
                    "model": body["model"],
                    "choices": [{"message": {"content": "chat"}}]
                }))
            }),
        )
        .route(
            "/v1/messages",
            post(|Json(body): Json<Value>| async move {
                Json(json!({
                    "model": body["model"],
                    "content": [{"type": "text", "text": "messages"}]
                }))
            }),
        )
        .route(
            "/v1/responses",
            post(|Json(body): Json<Value>| async move {
                Json(json!({"model": body["model"], "output_text": "responses"}))
            }),
        )
        .route(
            "/v1beta/models/delta:streamGenerateContent",
            post(|| async {
                Json(json!({
                    "modelVersion": "delta",
                    "candidates": [{"content": {"parts": [{"text": "gemini"}]}}]
                }))
            }),
        );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v1", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let output = timeout(
        Duration::from_secs(10),
        Command::new(env!("CARGO_BIN_EXE_modelprobe"))
            .env_clear()
            .env("NO_PROXY", "*")
            .kill_on_drop(true)
            .args(["test", &url, "--format", "json", "--strict"])
            .args(extra_args)
            .output(),
    )
    .await
    .expect("CLI timed out")
    .expect("cannot run modelprobe CLI");
    server.abort();
    assert!(output.status.success(), "{output:?}");
    serde_json::from_slice(&output.stdout).expect("CLI should emit a single JSON report")
}

fn assert_results(report: &Value, expected: &[(&str, &str, &str)]) {
    let results = report["results"].as_array().unwrap();
    assert_eq!(results.len(), expected.len());
    for (result, &(model, protocol, reply)) in results.iter().zip(expected) {
        assert_eq!(result["modelId"], model);
        assert_eq!(result["protocol"], protocol, "{model}");
        assert_eq!(result["status"], "passed", "{model}");
        assert_eq!(result["returnedModel"], model);
        assert_eq!(result["replyPreview"], reply, "{model}");
    }
}

#[tokio::test]
async fn automatic_batch_uses_each_models_protocol_in_directory_order() {
    let report = probe(
        json!([
            {"id": "alpha", "supported_endpoint_types": ["anthropic"]},
            {"id": "beta", "supported_endpoint_types": ["openai-response"]},
            {"id": "gamma", "supported_endpoint_types": ["openai"]},
            {"id": "delta", "supported_endpoint_types": ["gemini"]},
            {"id": "shared", "supported_endpoint_types": ["anthropic", "openai"]},
            {"id": "other", "supported_endpoint_types": ["openai-response", "anthropic"]}
        ]),
        &[],
    )
    .await;
    assert_eq!(report["protocol"], "openaiChat");
    assert_results(
        &report,
        &[
            ("alpha", "anthropicMessages", "messages"),
            ("beta", "openaiResponses", "responses"),
            ("gamma", "openaiChat", "chat"),
            ("delta", "geminiNative", "gemini"),
            ("shared", "openaiChat", "chat"),
            ("other", "openaiResponses", "responses"),
        ],
    );
}

#[tokio::test]
async fn missing_metadata_and_manual_ids_use_final_discovered_preference() {
    let report = probe(
        json!([
            {"id": "untagged"},
            {"id": "first", "supported_endpoint_types": ["openai-response"]},
            {"id": "second", "supported_endpoint_types": ["anthropic"]}
        ]),
        &["--models", "second,manual,untagged,first"],
    )
    .await;
    assert_eq!(report["protocol"], "openaiResponses");
    assert_results(
        &report,
        &[
            ("second", "anthropicMessages", "messages"),
            ("manual", "openaiResponses", "responses"),
            ("untagged", "openaiResponses", "responses"),
            ("first", "openaiResponses", "responses"),
        ],
    );
}

#[tokio::test]
async fn explicit_protocol_takes_precedence_over_directory_metadata() {
    let report = probe(
        json!([
            {"id": "alpha", "supported_endpoint_types": ["openai"]},
            {"id": "beta", "supported_endpoint_types": ["openai-response"]}
        ]),
        &["--protocol", "anthropic"],
    )
    .await;
    assert_eq!(report["protocol"], "anthropicMessages");
    assert_results(
        &report,
        &[
            ("alpha", "anthropicMessages", "messages"),
            ("beta", "anthropicMessages", "messages"),
        ],
    );
}
