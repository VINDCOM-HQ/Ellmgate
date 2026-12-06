use serde_json::json;

use super::*;

#[test]
fn lifted_fields_leave_the_body_and_unknown_fields_survive() {
    let record = json!({
        "id": "sn_1",
        "projectId": "global",
        "parentId": "sn_0",
        "order": 4,
        "title": "secret title",
        "futureField": { "kept": true },
        "time": { "created": 1, "updated": 2, "archived": 3, "compacting": 9 },
    });
    let sealed = seal(&record, SESSION_TOP, SESSION_TIME, &[]).unwrap();
    let body: Value = serde_json::from_slice(&sealed).unwrap();
    assert_eq!(body["v"], 1);
    for lifted in ["id", "projectId", "parentId", "order"] {
        assert!(body.get(lifted).is_none(), "{lifted} must be a column");
    }
    assert_eq!(body["time"], json!({ "compacting": 9 }));
    assert_eq!(body["futureField"], json!({ "kept": true }));
    let opened = open(&sealed).unwrap();
    let rebuilt = Rebuild::new()
        .field("id", json!("sn_1"))
        .time("created", Some(1))
        .time("updated", Some(2))
        .finish(opened, &[]);
    assert_eq!(rebuilt["title"], "secret title");
    assert_eq!(
        rebuilt["time"],
        json!({ "created": 1, "updated": 2, "compacting": 9 })
    );
}

#[test]
fn renamed_fields_are_stored_under_their_body_name_and_restored() {
    let checkpoint = json!({ "id": "cp_1", "hash": "abc", "name": "n" });
    let sealed = seal(
        &checkpoint,
        CHECKPOINT_TOP,
        CHECKPOINT_TIME,
        CHECKPOINT_RENAMES,
    )
    .unwrap();
    let body: Value = serde_json::from_slice(&sealed).unwrap();
    assert_eq!(body["tree"], "abc");
    assert!(body.get("hash").is_none());
    let rebuilt = Rebuild::new()
        .field("id", json!("cp_1"))
        .finish(open(&sealed).unwrap(), CHECKPOINT_RENAMES);
    assert_eq!(rebuilt["hash"], "abc");
}

#[test]
fn bodies_of_another_version_or_shape_are_refused() {
    assert!(open(br#"{"v":2,"x":1}"#).is_err());
    assert!(open(br#"{"x":1}"#).is_err());
    assert!(open(b"[1,2]").is_err());
    assert!(open(b"not json").is_err());
    assert!(seal(&json!([1]), ID_ONLY, &[], &[]).is_err());
}

#[test]
fn an_undecodable_block_is_reported_as_unsupported_with_its_order() {
    let block = unsupported_block("bk_1", "mg_1", "sn_1", "future", 7);
    assert_eq!(block["type"], UNSUPPORTED_BLOCK);
    assert_eq!(block["originalType"], "future");
    assert_eq!(block["order"], 7);
}

#[test]
fn required_and_time_helpers_read_record_fields() {
    let record = json!({ "id": "x", "empty": "", "time": { "created": 5 }, "updatedAt": 6 });
    assert_eq!(required(&record, "id").unwrap(), "x");
    assert!(required(&record, "empty").is_err());
    assert!(required(&record, "missing").is_err());
    assert_eq!(time_ms(&record, "created"), Some(5));
    assert_eq!(number_ms(&record, "updatedAt"), Some(6));
}
