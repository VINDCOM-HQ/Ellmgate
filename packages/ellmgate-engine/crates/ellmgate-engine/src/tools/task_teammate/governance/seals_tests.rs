use super::*;

#[tokio::test]
async fn a_sub_agent_whose_parent_row_is_gone_fails_closed() {
    let world = world("review-missing-ancestor");
    let (root, root_message) = world.root("build");
    let child = world
        .delegate(
            (&root, &root_message),
            "general",
            "Orphan (@general subagent)",
        )
        .await;
    let database = crate::delegation::seal::key_dir(&world.state.storage)
        .join("local")
        .join("ellmgate.db");
    let connection =
        rusqlite::Connection::open(&database).unwrap_or_else(|error| panic!("{error}"));
    connection
        .execute("PRAGMA foreign_keys = ON", [])
        .unwrap_or_else(|error| panic!("{error}"));
    connection
        .execute("DELETE FROM session WHERE id = ?1", rusqlite::params![root])
        .unwrap_or_else(|error| panic!("{error}"));
    drop(connection);
    let message = world.speak(&child, "general");
    let mut events = crate::event_hub::subscribe();
    let refused = delegator(&world.state, &world.directory, &child, &message);
    assert!(refused.is_err(), "an orphaned sub-agent cannot delegate");
    assert!(refusal_audited(
        &mut events,
        &child,
        crate::delegation::INTEGRITY_PERMISSION
    ));
    assert_eq!(
        crate::delegation::depth(&world.state, &world.directory, &child),
        crate::delegation::MAX_SUBAGENT_DEPTH
    );
}

#[tokio::test]
async fn a_sub_agent_whose_parent_agent_is_gone_is_read_only() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("review-ghost-parent");
    let (root, root_message) = world.root("build");
    let child_id = world
        .delegate((&root, &root_message), "general", "Old (@general subagent)")
        .await;
    world.amend(&child_id, |record| {
        record["delegation"]["parentAgent"] = json!("retired-persona");
        record["delegation"]["parentAgents"] = json!(["retired-persona"]);
    });
    let rules = world.rules(&child_id, "general");
    let write = json!({ "filePath": format!("{}/a.txt", world.directory), "content": "x" });
    assert_eq!(
        settle(
            &world,
            &child_id,
            &rules,
            "write",
            write,
            Reply::Reject(None)
        )
        .await,
        Seen::Denied
    );
}

#[tokio::test]
async fn a_sealed_sub_agent_round_trips_through_create_and_resume() {
    let world = world("seal-round-trip");
    let (root, message) = world.root("build");
    let child = world
        .delegate((&root, &message), "general", "Seal (@general subagent)")
        .await;
    assert_eq!(
        resume(&world, (&root, &message), &child).await.ok(),
        Some(child.clone())
    );
    let record =
        session::session_record(&world.state, &world.directory, &child).unwrap_or_default();
    assert!(crate::delegation::sealed(&world.state, &record));
    assert_eq!(
        crate::delegation::depth(&world.state, &world.directory, &child),
        1
    );
}

#[tokio::test]
async fn a_sub_agent_record_moved_to_another_parent_on_disk_is_refused() {
    let world = world("seal-moved-parent");
    let (root, message) = world.root("build");
    let (other, other_message) = world.root("build");
    let child = world
        .delegate((&root, &message), "general", "Moved (@general subagent)")
        .await;
    move_on_disk(&world, &child, &other);
    let mut events = crate::event_hub::subscribe();
    let refused = resume(&world, (&other, &other_message), &child).await;
    assert_eq!(
        refused.err().map(|error| error.to_string()),
        Some(crate::delegation::integrity_message())
    );
    assert!(refusal_audited(
        &mut events,
        &other,
        crate::delegation::INTEGRITY_PERMISSION
    ));
    let child_message = world.speak(&child, "general");
    assert!(delegator(&world.state, &world.directory, &child, &child_message).is_err());
    let rules = world.rules(&child, "general");
    assert_eq!(
        crate::delegation::approval_session(&child),
        child,
        "no shared root approvals"
    );
    let write = json!({ "filePath": format!("{}/x.txt", world.directory), "content": "x" });
    assert_eq!(
        settle(&world, &child, &rules, "write", write, Reply::Reject(None)).await,
        Seen::Denied,
        "a record that fails its check is read-only"
    );
}

#[tokio::test]
async fn a_seal_copied_from_another_record_is_refused() {
    let world = world("seal-copied");
    let (root, message) = world.root("build");
    let (other, other_message) = world.root("build");
    let donor = world
        .delegate(
            (&other, &other_message),
            "general",
            "Donor (@general subagent)",
        )
        .await;
    let child = world
        .delegate((&root, &message), "general", "Target (@general subagent)")
        .await;
    let donor_record =
        session::session_record(&world.state, &world.directory, &donor).unwrap_or_default();
    move_on_disk(&world, &child, &other);
    session::modify_session(&world.state, &world.directory, &child, &mut |record| {
        record["delegation"] = donor_record["delegation"].clone();
        record["permission"] = donor_record["permission"].clone();
        record[crate::delegation::seal::SEAL_FIELD] =
            donor_record[crate::delegation::seal::SEAL_FIELD].clone();
        true
    });
    assert_eq!(
        resume(&world, (&other, &other_message), &child)
            .await
            .err()
            .map(|error| error.to_string()),
        Some(crate::delegation::integrity_message())
    );
}

#[tokio::test]
async fn without_the_device_key_sub_agent_records_fail_closed() {
    let world = world("seal-no-key");
    let (root, message) = world.root("build");
    let child = world
        .delegate((&root, &message), "general", "Keyless (@general subagent)")
        .await;
    let key = crate::delegation::seal::key_dir(&world.state.storage)
        .join(crate::local_integrity::TEST_KEY_FILE);
    std::fs::remove_file(&key).unwrap_or_else(|error| panic!("{error}"));
    assert!(resume(&world, (&root, &message), &child).await.is_err());
    assert_eq!(
        crate::delegation::depth(&world.state, &world.directory, &child),
        crate::delegation::MAX_SUBAGENT_DEPTH
    );
}

#[tokio::test]
async fn a_sub_agent_whose_own_record_is_corrupt_fails_closed() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round2-corrupt-record");
    let (_, child) = child_of_build(&world).await;
    sql(
        &world,
        "UPDATE session SET body = ?1 WHERE id = ?2",
        &[&b"{ not json".to_vec(), &child],
    );
    fails_closed(&world, &child).await;
}

#[tokio::test]
async fn a_sub_agent_whose_record_hits_a_store_error_fails_closed() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round2-store-error");
    let (_, child) = child_of_build(&world).await;
    sql(
        &world,
        "UPDATE session SET body = ?1 WHERE id = ?2",
        &[&b"{\"v\":99}".to_vec(), &child],
    );
    fails_closed(&world, &child).await;
}

#[tokio::test]
async fn redelegating_a_record_that_fails_its_seal_is_refused() {
    let world = world("round2-redelegate-seal");
    let (_, child) = child_of_build(&world).await;
    session::modify_session(&world.state, &world.directory, &child, &mut |record| {
        record["permission"] = json!([]);
        true
    });
    let restricted = crate::delegation::child_restrictions(&[], true);
    let outcome =
        crate::delegation::redelegate(&world.state, &world.directory, &child, "plan", &restricted);
    assert!(outcome.is_err(), "a tampered record is not sealed again");
    let record =
        session::session_record(&world.state, &world.directory, &child).unwrap_or_default();
    assert!(!crate::delegation::sealed(&world.state, &record));
}

#[tokio::test]
async fn an_older_copy_of_a_sealed_record_is_refused() {
    let world = world("round2-rollback");
    let (root, child) = child_of_build(&world).await;
    let earlier =
        session::session_record(&world.state, &world.directory, &child).unwrap_or_default();
    let plan_message = world.speak(&root, "plan");
    let resumed = super::resume(&world, (&root, &plan_message), &child).await;
    assert!(resumed.is_ok(), "{resumed:?}");
    session::modify_session(&world.state, &world.directory, &child, &mut |record| {
        *record = earlier.clone();
        true
    });
    let restored = session::session_record(&world.state, &world.directory, &child);
    assert!(restored.is_some(), "the earlier copy is readable");
    let refused = super::resume(&world, (&root, &plan_message), &child).await;
    assert_eq!(
        refused.err().map(|error| error.to_string()),
        Some(crate::delegation::integrity_message())
    );
}

#[tokio::test]
async fn a_redelegate_whose_write_fails_leaves_the_freshness_mark_alone() {
    let world = world("round3-fresh-failed-write");
    let (_, child) = child_of_build(&world).await;
    let before = crate::delegation::freshness_floor(&child);
    block_updates(&world, &child);
    let failed = crate::delegation::redelegate(
        &world.state,
        &world.directory,
        &child,
        "build",
        &general_restrictions(),
    );
    allow_updates(&world);
    assert!(failed.is_err());
    assert_eq!(crate::delegation::freshness_floor(&child), before);
    crate::delegation::redelegate(
        &world.state,
        &world.directory,
        &child,
        "build",
        &general_restrictions(),
    )
    .unwrap_or_else(|error| panic!("{error}"));
    assert!(crate::delegation::freshness_floor(&child) > before);
}

#[tokio::test]
async fn a_reader_that_raced_a_redelegate_is_not_failed_but_a_replay_still_is() {
    let world = world("round3-fresh-race");
    let (_, child) = child_of_build(&world).await;
    let floor = crate::delegation::freshness_floor(&child);
    let read_before =
        session::session_record(&world.state, &world.directory, &child).unwrap_or_default();
    crate::delegation::redelegate(
        &world.state,
        &world.directory,
        &child,
        "build",
        &general_restrictions(),
    )
    .unwrap_or_else(|error| panic!("{error}"));
    assert!(crate::delegation::sealed_since(
        &world.state,
        &read_before,
        floor
    ));
    let later_floor = crate::delegation::freshness_floor(&child);
    assert!(!crate::delegation::sealed_since(
        &world.state,
        &read_before,
        later_floor
    ));
}
