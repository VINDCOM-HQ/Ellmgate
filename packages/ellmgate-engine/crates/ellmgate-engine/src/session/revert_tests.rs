use axum::http::StatusCode;
use serde_json::{Value, json};

use super::*;

async fn body_of(response: Response) -> Value {
    let bytes = axum::body::to_bytes(response.into_body(), 64 * 1024)
        .await
        .expect("body");
    serde_json::from_slice(&bytes).expect("json")
}

#[tokio::test]
async fn a_failed_revert_names_the_files_in_details_and_keeps_reasons_out_of_the_reply() {
    let outcome = UndoOutcome {
        ok: false,
        failed: vec![
            (
                String::from("src/app.ts"),
                String::from("Access is denied. (os error 5)"),
            ),
            (
                String::from("src/lib.ts"),
                String::from("the file is outside the project folder"),
            ),
        ],
    };
    let response = revert_failure(&outcome);
    assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
    let body = body_of(response).await;
    assert_eq!(body["error"]["code"], "revert_failed");
    assert_eq!(
        body["error"]["message"],
        crate::api_errors::ErrorCode::RevertFailed.message()
    );
    assert_eq!(
        body["error"]["details"],
        json!({ "failedFiles": ["src/app.ts", "src/lib.ts"] })
    );
    let text = body.to_string();
    assert!(!text.contains("denied"), "{text}");
    assert!(!text.contains("outside"), "{text}");
}

#[tokio::test]
async fn the_failed_file_list_is_bounded() {
    let outcome = UndoOutcome {
        ok: false,
        failed: (0..500)
            .map(|index| (format!("file-{index}.ts"), String::from("busy")))
            .collect(),
    };
    let body = body_of(revert_failure(&outcome)).await;
    let listed = body["error"]["details"]["failedFiles"]
        .as_array()
        .map(Vec::len)
        .unwrap_or_default();
    assert_eq!(listed, MAX_REPORTED_FAILED_FILES);
}
