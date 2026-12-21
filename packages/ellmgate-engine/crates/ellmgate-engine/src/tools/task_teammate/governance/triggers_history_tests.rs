use super::*;
use crate::api_v1::map::trigger_result::trigger_result;
use crate::harness_triggers::history;
use ellmgate_engine_api::Timestamp;

#[tokio::test(flavor = "current_thread")]
async fn each_step_stores_its_trigger_results_without_the_script_or_its_output() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let fixed = "test -f fixed.txt && echo FIXED-OUTPUT\n";
    let config = persona(
        json!({ "*": "allow" }),
        harness(
            vec![script(LINT, fixed)],
            vec![run_script("before_finish", LINT)],
            3,
        ),
    );
    let steps = vec![
        Step::Text,
        Step::Call(call("bash", json!({ "command": "touch fixed.txt" }))),
        Step::Text,
    ];
    let live = live(
        "triggers-history",
        Model::Scripted(Script::new(steps)),
        config,
    )
    .await;
    let (root, _) = live.ask_root("checker", "fix it");
    drive(&live, &root).await;
    let transcript = session::assemble_messages(&live.world.state, &live.world.directory, &root);
    let assistants: Vec<&str> = transcript
        .iter()
        .filter(|message| message["info"]["role"] == "assistant")
        .filter_map(|message| message["info"]["id"].as_str())
        .collect();
    let stored = history::stored(&transcript);
    let records: Vec<String> = transcript
        .iter()
        .filter_map(|message| message["info"].get(history::FIELD))
        .map(Value::to_string)
        .collect();
    assert_eq!(records.len(), 2, "{records:?}");
    assert!(
        records
            .iter()
            .all(|record| !record.contains("test -f") && !record.contains("FIXED-OUTPUT")),
        "{records:?}"
    );
    let results: Vec<Value> = stored
        .iter()
        .filter_map(|found| trigger_result(found, &root))
        .map(|result| serde_json::to_value(result).unwrap_or_default())
        .collect();
    assert_eq!(results.len(), 2, "{results:?}");
    assert_eq!(results[0]["outcome"], "failed");
    assert_eq!(results[0]["exitCode"], 1);
    assert_eq!(results[1]["outcome"], "passed");
    for result in &results {
        assert_eq!(result["sessionId"], root.as_str());
        assert_eq!(result["name"], LINT);
        assert!(result.get("rootSessionId").is_none(), "{result}");
        let after = result["messageId"].as_str().unwrap_or_default();
        assert!(assistants.contains(&after), "{result}");
    }
    let recorded: Vec<Option<Timestamp>> = results
        .iter()
        .map(|result| {
            result["createdAt"]
                .as_str()
                .and_then(|text| Timestamp::parse(text).ok())
        })
        .collect();
    assert!(recorded.iter().all(Option::is_some), "{results:?}");
    assert!(recorded[0] <= recorded[1], "{results:?}");
    let result_ids: Vec<&str> = results
        .iter()
        .filter_map(|result| result["resultId"].as_str())
        .collect();
    assert_eq!(result_ids.len(), 2, "{results:?}");
    assert_ne!(result_ids[0], result_ids[1]);
    assert!(
        result_ids
            .iter()
            .all(|id| ellmgate_eid::is_eid(id, ellmgate_eid::EidKind::TriggerResult)),
        "{result_ids:?}"
    );
    assert!(crate::harness_triggers::in_flight::held(&root).is_empty());
}
