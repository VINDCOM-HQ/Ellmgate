use std::time::Duration;

use ellmgate_gateway::lifecycle::Lifecycle;

use crate::capture::{capture, install};

#[tokio::test(start_paused = true)]
async fn tasks_still_running_at_the_cap_are_counted_and_logged() {
    install();
    let logs = capture();
    let lifecycle = Lifecycle::new();
    lifecycle.spawn(std::future::pending::<()>());
    lifecycle.spawn(std::future::pending::<()>());
    lifecycle.spawn(async {});
    tokio::task::yield_now().await;

    let unfinished = lifecycle.drain_tasks(Duration::from_secs(1)).await;

    assert_eq!(unfinished, 2);
    let text = logs.text();
    assert!(text.contains("WARN"), "{text}");
    assert!(text.contains("unfinished=2"), "{text}");
}
