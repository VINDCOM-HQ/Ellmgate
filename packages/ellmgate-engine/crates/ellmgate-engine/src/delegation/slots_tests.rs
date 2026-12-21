use std::time::Duration;

use super::*;
use crate::resources::overrides::{Adjustable, install, machine};

fn admitted(root: &str, session: &str, parent: &str) -> Admission {
    admit(Admitting {
        root,
        session_id: Some(session),
        parent_session_id: parent,
        limits: RunLimits::default(),
    })
    .unwrap_or_else(|refusal| panic!("{session}: {refusal:?}"))
}

async fn starts_within(admission: Admission, wait: Duration) -> Option<Slot> {
    tokio::time::timeout(wait, admission.start())
        .await
        .ok()
        .and_then(Result::ok)
}

#[tokio::test]
async fn the_machine_sets_how_many_run_and_a_bigger_machine_lets_more_in() {
    let root = "slots-grow-root";
    let probe = Adjustable::new(machine(1, 64));
    let _probe = install(root, probe.clone());
    let first = occupy(root, "slots-grow-a").await;
    let waiting = tokio::spawn(admitted(root, "slots-grow-b", root).start());
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert_eq!(running(root), 1);
    probe.set(machine(8, 64));
    let second = tokio::time::timeout(Duration::from_secs(5), waiting).await;
    assert!(matches!(second, Ok(Ok(Ok(_)))), "the recheck lets it in");
    assert_eq!(running(root), 2);
    drop(first);
}

#[tokio::test]
async fn a_smaller_machine_holds_new_work_back_without_stopping_running_work() {
    let root = "slots-shrink-root";
    let probe = Adjustable::new(machine(8, 64));
    let _probe = install(root, probe.clone());
    let running_now = [
        occupy(root, "slots-shrink-a").await,
        occupy(root, "slots-shrink-b").await,
    ];
    probe.set(machine(1, 64));
    let held_back = starts_within(
        admitted(root, "slots-shrink-c", root),
        Duration::from_millis(200),
    )
    .await;
    assert!(held_back.is_none(), "no new work past the smaller capacity");
    assert_eq!(running(root), 2, "running work keeps going");
    drop(running_now);
}

#[tokio::test]
async fn waiting_work_starts_in_the_order_it_arrived() {
    let root = "slots-order-root";
    let _probe = install(root, Adjustable::new(machine(1, 64)));
    let first = occupy(root, "slots-order-a").await;
    let (sender, mut order) = tokio::sync::mpsc::unbounded_channel();
    for label in ["b", "c", "d"] {
        let admission = admitted(root, &format!("slots-order-{label}"), root);
        let sender = sender.clone();
        tokio::spawn(async move {
            if let Ok(slot) = admission.start().await {
                let _ = sender.send(label);
                tokio::time::sleep(Duration::from_millis(30)).await;
                drop(slot);
            }
        });
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    drop(first);
    let mut seen = Vec::new();
    while seen.len() < 3 {
        match tokio::time::timeout(Duration::from_secs(5), order.recv()).await {
            Ok(Some(label)) => seen.push(label),
            _ => break,
        }
    }
    assert_eq!(seen, vec!["b", "c", "d"]);
}

#[tokio::test]
async fn a_stopped_parent_stops_a_queued_start() {
    let root = "slots-stop-root";
    let parent = "slots-stop-parent";
    let _probe = install(root, Adjustable::new(machine(1, 64)));
    let _turn = crate::abort::register(parent);
    let first = occupy(root, "slots-stop-a").await;
    let queued = tokio::spawn(admitted(root, "slots-stop-b", parent).start());
    tokio::time::sleep(Duration::from_millis(100)).await;
    crate::abort::trigger(parent);
    crate::abort::clear(parent);
    let ended = tokio::time::timeout(Duration::from_secs(5), queued).await;
    assert!(matches!(ended, Ok(Ok(Err(Stopped)))));
    drop(first);
    assert_eq!(running(root), 0);
}

#[tokio::test]
async fn an_admission_made_after_the_stop_never_starts() {
    let root = "slots-late-root";
    let parent = "slots-late-parent";
    let _turn = crate::abort::register(parent);
    crate::abort::trigger(parent);
    let late = admitted(root, "slots-late-child", parent);
    assert!(matches!(late.start().await, Err(Stopped)));
    crate::abort::clear(parent);
    assert!(!tracked(root));
}

#[test]
fn the_queue_refusal_carries_the_live_limit() {
    let root = "slots-limit-root";
    let limits = RunLimits {
        max_queued: Some(2),
        ..RunLimits::default()
    };
    let request = |session| Admitting {
        root,
        session_id: Some(session),
        parent_session_id: root,
        limits,
    };
    let kept: Vec<Admission> = ["slots-limit-a", "slots-limit-b"]
        .into_iter()
        .filter_map(|session| admit(request(session)).ok())
        .collect();
    assert_eq!(kept.len(), 2);
    assert!(matches!(
        admit(request("slots-limit-c")),
        Err(Refusal::Full(2))
    ));
}

fn admitted_by(root: &str, session: &str, delegator: &str, limits: RunLimits) -> Admission {
    admit(Admitting {
        root,
        session_id: Some(session),
        parent_session_id: delegator,
        limits,
    })
    .unwrap_or_else(|refusal| panic!("{session}: {refusal:?}"))
}

#[tokio::test]
async fn a_delegator_runs_at_most_its_own_parallel_limit_while_others_start() {
    let root = "slots-delegator-root";
    let _probe = install(root, Adjustable::new(machine(8, 64)));
    let one = RunLimits {
        max_running: Some(1),
        ..RunLimits::default()
    };
    let first = starts_within(
        admitted_by(root, "slots-delegator-a1", "slots-delegator-a", one),
        Duration::from_secs(2),
    )
    .await;
    assert!(first.is_some());
    let second =
        tokio::spawn(admitted_by(root, "slots-delegator-a2", "slots-delegator-a", one).start());
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert_eq!(
        running(root),
        1,
        "the delegator's own limit holds its second child"
    );
    assert_eq!(waiting(root), 1);
    let other = starts_within(
        admitted_by(
            root,
            "slots-delegator-b1",
            "slots-delegator-b",
            RunLimits::default(),
        ),
        Duration::from_secs(2),
    )
    .await;
    assert!(
        other.is_some(),
        "another delegator's child is not held behind it"
    );
    assert_eq!(running(root), 2);
    drop(first);
    let started = tokio::time::timeout(Duration::from_secs(5), second).await;
    assert!(matches!(started, Ok(Ok(Ok(_)))));
    drop(other);
}

#[tokio::test]
async fn the_tree_limit_bounds_every_delegator_together() {
    let root = "slots-tree-root";
    let _probe = install(root, Adjustable::new(machine(3, 64)));
    let mut kept = Vec::new();
    for delegator in ["slots-tree-d1", "slots-tree-d2"] {
        let slot = starts_within(
            admitted_by(
                root,
                &format!("{delegator}-child"),
                delegator,
                RunLimits::default(),
            ),
            Duration::from_secs(2),
        )
        .await;
        kept.push(slot);
    }
    assert!(kept.iter().all(Option::is_some));
    let third = starts_within(
        admitted_by(
            root,
            "slots-tree-d3-child",
            "slots-tree-d3",
            RunLimits::default(),
        ),
        Duration::from_millis(200),
    )
    .await;
    assert!(
        third.is_none(),
        "the tree holds no more than the machine allows"
    );
}
