use serde_json::{Value, json};

use super::*;

fn temp_storage(name: &str) -> Storage {
    let root = std::env::temp_dir().join(format!(
        "ellmgate-engine-memory-read-{name}-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    Storage::at(root)
}

fn seed(storage: &Storage, id: &str, hall: &str) {
    let fact = json!({
        "id": id,
        "workspace": "ws1",
        "hall": hall,
        "text": format!("fact in {hall}"),
        "createdAt": 1,
        "updatedAt": 1,
    });
    crate::store::test_support::repo(storage)
        .put_memory_fact("ws1", &fact)
        .expect("seed fact");
}

#[test]
fn the_list_hides_disallowed_halls() {
    let storage = temp_storage("list-excluded");
    seed(&storage, "mem_0000000000000001", "personal");
    seed(&storage, "mem_0000000000000002", "team");
    let excluded = vec![String::from("personal")];
    let facts = visible_facts(&storage, "ws1", None, &excluded);
    let halls: Vec<&str> = facts
        .iter()
        .filter_map(|fact| fact.get("hall").and_then(Value::as_str))
        .collect();
    assert_eq!(halls, vec!["team"]);
    assert!(visible_facts(&storage, "ws1", Some("personal"), &excluded).is_empty());
}

#[test]
fn a_malformed_policy_hides_the_whole_list() {
    let config = json!({ "memoryPolicy": { "enabled": true, "disallowedHalls": "personal" } });
    assert_eq!(excluded_halls(&config), None);
}

#[test]
fn fact_ids_must_be_mem_and_sixteen_lowercase_hex() {
    assert!(is_fact_id("mem_0123456789abcdef"));
    for id in [
        "",
        "mem_",
        "mem_0123456789abcde",
        "mem_0123456789abcdef0",
        "mem_0123456789ABCDEF",
        "mem_0123456789abcdeg",
        "../../../config",
        "mem_..%2f..%2fconfig",
        "fact_0123456789abcdef",
    ] {
        assert!(!is_fact_id(id), "{id}");
    }
}

#[test]
fn forget_refuses_a_malformed_id_without_touching_storage() {
    let storage = temp_storage("forget-traversal");
    seed(&storage, "mem_0000000000000001", "team");
    assert!(!forget(&storage, "ws1", "../../outside"));
    assert!(storage.ensure_access().is_ok());
    assert!(forget(&storage, "ws1", "mem_0000000000000001"));
}

#[test]
fn new_fact_ids_match_the_accepted_format() {
    let storage = temp_storage("new-id");
    let fact = remember(
        &storage,
        &json!({ "memoryPolicy": { "enabled": true } }),
        "ws1",
        &NewFact {
            hall: "team",
            text: "sarah owns billing",
            source_session: None,
            source_message: None,
        },
    )
    .expect("remember");
    assert!(is_fact_id(fact["id"].as_str().expect("id")));
}

#[test]
fn only_suggested_halls_are_logged_by_name() {
    assert_eq!(loggable_hall("decisions"), "decisions");
    assert_eq!(loggable_hall("tech_stack"), "tech_stack");
    assert_eq!(loggable_hall("acme_merger_plans"), "custom");
}
