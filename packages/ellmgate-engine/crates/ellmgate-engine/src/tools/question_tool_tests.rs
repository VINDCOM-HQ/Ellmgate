use super::*;

fn input() -> Value {
    json!({
        "questions": [{
            "question": "  Which database?  ",
            "header": "A header that is far longer than thirty characters",
            "options": [
                { "label": "Postgres (Recommended)", "description": "Relational" },
                { "label": "SQLite", "description": "Embedded" }
            ],
            "multiple": true
        }]
    })
}

#[test]
fn the_definition_is_a_function_named_question_with_the_catalog_schema() {
    let definition = definition();
    assert_eq!(definition["function"]["name"], json!("question"));
    assert_eq!(
        definition["function"]["parameters"]["required"],
        json!(["questions"])
    );
    assert!(is_question("question"));
    assert!(!is_question("bash"));
}

#[test]
fn questions_are_trimmed_capped_and_allow_a_typed_answer() {
    let questions = engine_questions(&input()).expect("valid input");
    let first = &questions[0];
    assert_eq!(first["question"], json!("Which database?"));
    assert_eq!(
        first["header"].as_str().map(|text| text.chars().count()),
        Some(30)
    );
    assert_eq!(first["custom"], json!(true));
    assert_eq!(first["multiple"], json!(true));
    assert_eq!(first["options"][1]["label"], json!("SQLite"));
}

#[test]
fn malformed_or_empty_input_is_refused_before_anything_is_asked() {
    assert!(engine_questions(&json!({})).is_err());
    assert!(engine_questions(&json!({ "questions": [] })).is_err());
    assert!(
        engine_questions(&json!({
            "questions": [{ "question": " ", "header": "H", "options": [] }]
        }))
        .is_err()
    );
    assert!(
        engine_questions(&json!({
            "questions": [{ "question": "Q", "header": "H", "options": [{ "label": "", "description": "" }] }]
        }))
        .is_err()
    );
}

#[test]
fn answers_are_reported_against_their_questions() {
    let questions = engine_questions(&input()).expect("valid input");
    let output = answers_output(&questions, &json!([["Postgres (Recommended)", "SQLite"]]));
    assert!(output.contains("\"Which database?\" = \"Postgres (Recommended), SQLite\""));
    let unanswered = answers_output(&questions, &json!([]));
    assert!(unanswered.contains("(no answer)"));
}

#[tokio::test]
async fn an_answered_question_returns_the_answers_and_a_dismissed_one_fails() {
    let session = format!("ses_question_tool_{}", std::process::id());
    let directory = std::env::temp_dir().to_string_lossy().to_string();
    let asked = tokio::spawn({
        let session = session.clone();
        let directory = directory.clone();
        async move { execute(&directory, &session, "msg_1", "call_1", &input()).await }
    });
    let pending = loop {
        let found = crate::question::list()
            .into_iter()
            .find(|entry| entry.get("sessionId").and_then(Value::as_str) == Some(session.as_str()));
        if let Some(found) = found {
            break found;
        }
        tokio::task::yield_now().await;
    };
    assert_eq!(pending["tool"]["callId"], json!("call_1"));
    let id = pending["id"].as_str().unwrap_or_default().to_string();
    crate::question::reply_registry(&id, json!([["SQLite"]]));
    let result = asked.await.expect("task").expect("answered");
    assert_eq!(result.metadata_json()["answers"], json!([["SQLite"]]));
    assert!(result.output.contains("SQLite"));

    let dismissed_session = format!("{session}_dismissed");
    let dismissed = tokio::spawn({
        let session = dismissed_session.clone();
        async move { execute(&directory, &session, "msg_2", "call_2", &input()).await }
    });
    let pending = loop {
        let found = crate::question::list().into_iter().find(|entry| {
            entry.get("sessionId").and_then(Value::as_str) == Some(dismissed_session.as_str())
        });
        if let Some(found) = found {
            break found;
        }
        tokio::task::yield_now().await;
    };
    crate::question::reject_registry(pending["id"].as_str().unwrap_or_default());
    assert!(dismissed.await.expect("task").is_err());
}
