use std::time::Duration;

use super::*;

fn globs(entries: &[&str]) -> Vec<String> {
    entries.iter().map(|entry| (*entry).to_string()).collect()
}

async fn claimed(
    root: &str,
    session_id: &str,
    scope: Option<&[String]>,
    stop: &StopWatch,
) -> Option<ClaimGuard> {
    claim_writes(
        WriteClaim {
            root,
            session_id,
            parent_session_id: root,
            globs: scope,
        },
        stop,
    )
    .await
}

async fn waits(root: &str, session_id: &str, scope: Option<&[String]>, stop: &StopWatch) -> bool {
    tokio::time::timeout(
        Duration::from_millis(150),
        claimed(root, session_id, scope, stop),
    )
    .await
    .is_err()
}

async fn queued_behind(root: &str, count: usize) {
    let queued = tokio::time::timeout(Duration::from_secs(10), async {
        while waiting(root) < count {
            tokio::task::yield_now().await;
        }
    })
    .await;
    assert!(queued.is_ok(), "{count} writer(s) queued under {root}");
}

#[tokio::test]
async fn overlapping_scopes_wait_and_disjoint_ones_run_together() {
    let root = "claims-overlap-root";
    let stop = StopWatch::on(root);
    let src = globs(&["src/**"]);
    let first = claimed(root, "claims-overlap-a", Some(&src), &stop).await;
    assert!(first.is_some());
    let nested = globs(&["src/lib/*.rs"]);
    assert!(waits(root, "claims-overlap-b", Some(&nested), &stop).await);
    let docs = globs(&["docs/**"]);
    let beside = claimed(root, "claims-overlap-c", Some(&docs), &stop).await;
    assert!(beside.is_some());
    assert_eq!(held(root), 2);
    drop(first);
    let after = tokio::time::timeout(
        Duration::from_secs(5),
        claimed(root, "claims-overlap-b", Some(&nested), &stop),
    )
    .await;
    assert!(after.is_ok_and(|guard| guard.is_some()));
    drop(beside);
}

#[tokio::test]
async fn a_writer_without_a_scope_is_alone_among_writers() {
    let root = "claims-alone-root";
    let stop = StopWatch::on(root);
    let docs = globs(&["docs/**"]);
    let scoped = claimed(root, "claims-alone-a", Some(&docs), &stop).await;
    assert!(waits(root, "claims-alone-b", None, &stop).await);
    drop(scoped);
    let alone = claimed(root, "claims-alone-b", None, &stop).await;
    assert!(alone.is_some());
    assert!(waits(root, "claims-alone-c", Some(&docs), &stop).await);
    assert!(waits(root, "claims-alone-d", None, &stop).await);
}

#[tokio::test]
async fn a_sub_agent_never_waits_on_its_own_ancestors() {
    let root = "claims-lineage-root";
    let stop = StopWatch::on(root);
    let parent = claimed(root, "claims-lineage-parent", None, &stop).await;
    assert!(parent.is_some());
    let child = tokio::time::timeout(
        Duration::from_secs(1),
        claim_writes(
            WriteClaim {
                root,
                session_id: "claims-lineage-child",
                parent_session_id: "claims-lineage-parent",
                globs: None,
            },
            &stop,
        ),
    )
    .await;
    assert!(child.is_ok_and(|guard| guard.is_some()));
}

#[tokio::test]
async fn trees_do_not_share_claims() {
    let stop = StopWatch::on("claims-trees-one");
    let one = claimed("claims-trees-one", "claims-trees-a", None, &stop).await;
    let other = claimed("claims-trees-two", "claims-trees-b", None, &stop).await;
    assert!(one.is_some() && other.is_some());
}

#[tokio::test]
async fn a_stopped_wait_gives_up_its_place_in_line() {
    let root = "claims-stop-root";
    let parent = "claims-stop-parent";
    let _turn = crate::abort::register(parent);
    let stop = StopWatch::on(parent);
    let running = StopWatch::on(root);
    let first = claimed(root, "claims-stop-a", None, &running).await;
    let waiting = tokio::spawn(async move {
        let stop = stop;
        claimed(root, "claims-stop-b", None, &stop).await.is_some()
    });
    queued_behind(root, 1).await;
    crate::abort::trigger(parent);
    let gave_up = tokio::time::timeout(Duration::from_secs(5), waiting).await;
    assert!(matches!(gave_up, Ok(Ok(false))));
    drop(first);
    let next = tokio::time::timeout(
        Duration::from_secs(1),
        claimed(root, "claims-stop-c", None, &running),
    )
    .await;
    assert!(next.is_ok_and(|guard| guard.is_some()));
    crate::abort::clear(parent);
}

#[tokio::test]
async fn waiting_writers_are_served_in_order() {
    let root = "claims-order-root";
    let stop = StopWatch::on(root);
    let first = claimed(root, "claims-order-a", None, &stop).await;
    let src = globs(&["src/**"]);
    let queued = tokio::spawn({
        let src = src.clone();
        async move {
            let stop = StopWatch::on(root);
            claimed(root, "claims-order-b", Some(&src), &stop)
                .await
                .is_some()
        }
    });
    queued_behind(root, 1).await;
    let docs = globs(&["src/x.rs"]);
    assert!(
        waits(root, "claims-order-c", Some(&docs), &stop).await,
        "a later overlapping writer does not jump the line"
    );
    drop(first);
    assert!(matches!(
        tokio::time::timeout(Duration::from_secs(5), queued).await,
        Ok(Ok(true))
    ));
}

fn nested<'a>(
    root: &'a str,
    session_id: &'a str,
    parent: &'a str,
    scope: Option<&'a [String]>,
) -> WriteClaim<'a> {
    WriteClaim {
        root,
        session_id,
        parent_session_id: parent,
        globs: scope,
    }
}

async fn granted_within(request: WriteClaim<'_>, stop: &StopWatch) -> Option<ClaimGuard> {
    tokio::time::timeout(Duration::from_secs(2), claim_writes(request, stop))
        .await
        .ok()
        .flatten()
}

async fn sibling_waiting(
    root: &'static str,
    session: &'static str,
    scope: Vec<String>,
) -> tokio::task::JoinHandle<bool> {
    let handle = tokio::spawn(async move {
        let stop = StopWatch::on(root);
        claimed(root, session, Some(&scope), &stop).await.is_some()
    });
    queued_behind(root, 1).await;
    assert_eq!(waiting(root), 1, "the sibling is waiting");
    handle
}

#[tokio::test]
async fn a_nested_writer_is_not_held_up_by_its_parents_waiting_sibling() {
    let root = "claims-nested-root";
    let stop = StopWatch::on(root);
    let src = globs(&["src/**"]);
    let parent = claimed(root, "claims-nested-p", Some(&src), &stop).await;
    assert!(parent.is_some());
    let sibling = sibling_waiting(root, "claims-nested-w", src.clone()).await;
    let narrower = globs(&["src/x/**"]);
    let scoped = granted_within(
        nested(root, "claims-nested-pc", "claims-nested-p", Some(&narrower)),
        &stop,
    )
    .await;
    assert!(scoped.is_some(), "a scoped child of the holder runs");
    drop(scoped);
    let unscoped = granted_within(
        nested(root, "claims-nested-pd", "claims-nested-p", None),
        &stop,
    )
    .await;
    assert!(unscoped.is_some(), "an unscoped child of the holder runs");
    drop((unscoped, parent));
    assert!(matches!(
        tokio::time::timeout(Duration::from_secs(5), sibling).await,
        Ok(Ok(true))
    ));
}

#[tokio::test]
async fn siblings_with_unscoped_children_do_not_deadlock() {
    let root = "claims-siblings-root";
    let stop = StopWatch::on(root);
    let docs = globs(&["docs/**"]);
    let src = globs(&["src/**"]);
    let first = claimed(root, "claims-siblings-a", Some(&docs), &stop).await;
    let second = claimed(root, "claims-siblings-b", Some(&src), &stop).await;
    assert!(first.is_some() && second.is_some());
    let first_child = granted_within(
        nested(root, "claims-siblings-ac", "claims-siblings-a", None),
        &stop,
    )
    .await;
    let second_child = granted_within(
        nested(root, "claims-siblings-bc", "claims-siblings-b", None),
        &stop,
    )
    .await;
    assert!(first_child.is_some(), "bounded by its parent's docs scope");
    assert!(second_child.is_some(), "bounded by its parent's src scope");
}

#[tokio::test]
async fn unrelated_writers_still_queue_in_order() {
    let root = "claims-fifo-root";
    let stop = StopWatch::on(root);
    let src = globs(&["src/**"]);
    let holder = claimed(root, "claims-fifo-a", Some(&src), &stop).await;
    let earlier = sibling_waiting(root, "claims-fifo-b", src.clone()).await;
    let later = globs(&["src/y.rs"]);
    assert!(
        waits(root, "claims-fifo-c", Some(&later), &stop).await,
        "an unrelated later writer waits behind the earlier one"
    );
    drop(holder);
    assert!(matches!(
        tokio::time::timeout(Duration::from_secs(5), earlier).await,
        Ok(Ok(true))
    ));
}
