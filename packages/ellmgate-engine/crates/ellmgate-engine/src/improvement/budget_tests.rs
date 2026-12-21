use std::collections::HashMap;
use std::sync::Mutex;

use super::*;

#[derive(Default)]
struct FakeSpend {
    costs: Mutex<HashMap<String, Option<f64>>>,
}

impl FakeSpend {
    fn set(&self, session: &str, cost: f64) {
        if let Ok(mut costs) = self.costs.lock() {
            costs.insert(session.to_string(), Some(cost));
        }
    }

    fn unreadable(&self, session: &str) {
        if let Ok(mut costs) = self.costs.lock() {
            costs.insert(session.to_string(), None);
        }
    }
}

impl SpendSource for FakeSpend {
    fn spent(&self, session_id: &str) -> Option<f64> {
        self.costs
            .lock()
            .ok()
            .and_then(|costs| costs.get(session_id).copied())
            .unwrap_or(Some(0.0))
    }
}

#[derive(Default)]
struct FakeStopper {
    stopped: Mutex<Vec<String>>,
}

impl Stopper for FakeStopper {
    fn stop(&self, session_id: &str) {
        if let Ok(mut stopped) = self.stopped.lock() {
            stopped.push(session_id.to_string());
        }
    }
}

#[test]
fn the_ledger_adds_finished_probes_running_probes_and_role_calls() {
    let spend = FakeSpend::default();
    let ledger = Ledger::new(1.0);
    ledger.add_role(0.05);
    ledger.started("p0");
    spend.set("p0", 0.2);
    assert!((ledger.spent(&spend).unwrap_or_default() - 0.25).abs() < 1e-9);
    ledger.finished("p0", 0.3);
    assert!((ledger.settled() - 0.35).abs() < 1e-9);
    assert!((ledger.mean_probe_cost() - 0.3).abs() < 1e-9);
    assert!(ledger.affords_another());
    ledger.finished("p1", 0.4);
    assert!(!ledger.affords_another());
}

#[test]
fn the_watcher_stops_every_running_probe_at_the_ceiling() {
    let spend = FakeSpend::default();
    let stopper = FakeStopper::default();
    let ledger = Ledger::new(1.0);
    ledger.started("p1");
    ledger.started("p2");
    spend.set("p1", 0.4);
    assert!(!ledger.check(&spend, &stopper));
    spend.set("p2", 0.7);
    assert!(ledger.check(&spend, &stopper));
    let stopped = stopper
        .stopped
        .lock()
        .map(|list| list.clone())
        .unwrap_or_default();
    assert_eq!(stopped, vec!["p1", "p2"]);
    assert!(ledger.was_stopped("p1"));
    assert!(ledger.was_stopped("p2"));
}

#[tokio::test(flavor = "current_thread")]
async fn the_watch_loop_stops_probes_once_spend_crosses_the_ceiling() {
    let spend = Arc::new(FakeSpend::default());
    let stopper = Arc::new(FakeStopper::default());
    let ledger = Ledger::new(0.5);
    ledger.started("p1");
    let done = CancellationToken::new();
    let watcher = tokio::spawn(watch(
        ledger.clone(),
        spend.clone(),
        stopper.clone(),
        done.clone(),
    ));
    tokio::time::sleep(WATCH_INTERVAL * 2).await;
    assert!(!ledger.was_stopped("p1"));
    spend.set("p1", 0.6);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while !ledger.was_stopped("p1") && std::time::Instant::now() < deadline {
        tokio::time::sleep(WATCH_INTERVAL).await;
    }
    done.cancel();
    let _ = watcher.await;
    assert!(ledger.was_stopped("p1"));
    let stopped = stopper
        .stopped
        .lock()
        .map(|list| list.clone())
        .unwrap_or_default();
    assert!(stopped.contains(&String::from("p1")));
}

#[test]
fn reaching_the_ceiling_also_stops_role_calls() {
    let spend = FakeSpend::default();
    let stopper = FakeStopper::default();
    let ledger = Ledger::new(0.1);
    let role = ledger.role_stop();
    ledger.add_role(0.05);
    assert!(!ledger.check(&spend, &stopper));
    assert!(!role.is_cancelled());
    ledger.add_role(0.06);
    assert!(ledger.check(&spend, &stopper));
    assert!(role.is_cancelled());
    assert!(ledger.role_stop().is_cancelled());
}

#[test]
fn an_unreadable_spend_counts_as_exhausted_and_stops_the_probes() {
    let spend = FakeSpend::default();
    let stopper = FakeStopper::default();
    let ledger = Ledger::new(10.0);
    ledger.started("p1");
    ledger.started("p2");
    spend.set("p1", 0.1);
    assert!(!ledger.check(&spend, &stopper));
    spend.unreadable("p2");
    assert_eq!(ledger.spent(&spend), None);
    assert!(ledger.exhausted(&spend));
    assert!(ledger.check(&spend, &stopper));
    assert!(ledger.was_stopped("p1"));
    assert!(ledger.was_stopped("p2"));
    assert!(ledger.role_stop().is_cancelled());
}

#[test]
fn a_finished_probe_whose_cost_cannot_be_read_uses_up_the_ceiling() {
    let ledger = Ledger::new(0.5);
    ledger.finished("p1", ledger.cost_or_ceiling(None));
    assert!(!ledger.affords_another());
}
