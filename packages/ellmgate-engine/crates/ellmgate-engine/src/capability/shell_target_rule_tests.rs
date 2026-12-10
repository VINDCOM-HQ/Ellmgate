use serde_json::{Value, json};

use super::test_support::{Outcome, settle, under};

const BASH: &str = "/bin/bash";

fn base() -> Value {
    json!({ "permission": "*", "pattern": "*", "action": "allow" })
}

fn organisation(position: u64, rule: Value) -> Value {
    let fields = rule
        .as_object()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .chain([
            (String::from("managed"), Value::Bool(true)),
            (String::from("position"), Value::from(position)),
        ])
        .collect();
    Value::Object(fields)
}

fn intent_allows() -> Vec<Value> {
    ["network", "delete", "write"]
        .into_iter()
        .map(|intent| json!({ "permission": "*", "pattern": "*", "intent": intent, "action": "allow" }))
        .collect()
}

fn stack(rules: Vec<Value>) -> Vec<Value> {
    std::iter::once(base())
        .chain(intent_allows())
        .chain(
            rules.into_iter().enumerate().map(|(index, rule)| {
                organisation(u64::try_from(index).unwrap_or(u64::MAX) + 1, rule)
            }),
        )
        .collect()
}

fn capability(name: &str, pattern: &str, action: &str) -> Value {
    json!({ "permission": format!("capability:{name}"), "pattern": pattern, "action": action })
}

async fn lock() -> tokio::sync::MutexGuard<'static, ()> {
    crate::denial_tracker::denial_tracker_test_lock()
        .lock()
        .await
}

async fn run(session: &str, command: &str, ruleset: &[Value]) -> Outcome {
    settle(
        session,
        BASH,
        "bash",
        json!({ "command": command }),
        ruleset,
    )
    .await
}

#[tokio::test]
async fn a_targeted_network_deny_refuses_only_the_named_host() {
    let _guard = lock().await;
    let session = under("shell-target-network", json!([]));
    let rules = stack(vec![capability(
        "network_outbound",
        "https://host.example/*",
        "deny",
    )]);
    assert!(
        run(&session, "curl https://host.example/x", &rules)
            .await
            .denied()
    );
    let other = run(&session, "curl -sS https://other.example/x", &rules).await;
    assert!(other.allowed(), "{other:?}");
    assert!(
        run(
            &session,
            "wget -O page.html https://host.example/page",
            &rules
        )
        .await
        .denied()
    );
}

#[tokio::test]
async fn a_targeted_delete_deny_refuses_only_paths_under_it() {
    let _guard = lock().await;
    let session = under("shell-target-delete", json!([]));
    let rules = stack(vec![capability("file_delete", "/repo/secrets/*", "deny")]);
    assert!(run(&session, "rm /repo/secrets/a", &rules).await.denied());
    let other = run(&session, "rm -f /repo/other/a", &rules).await;
    assert!(other.allowed(), "{other:?}");
    assert!(
        run(&session, "rm /repo/other/a /repo/secrets/b", &rules)
            .await
            .denied()
    );
}

#[tokio::test]
async fn a_higher_rule_decides_each_targeted_effect() {
    let _guard = lock().await;
    let session = under("shell-target-order", json!([]));
    let allow_on_top = stack(vec![
        capability("file_delete", "/repo/secrets/*", "deny"),
        capability("file_delete", "/repo/secrets/scratch/*", "allow"),
    ]);
    assert!(
        run(&session, "rm /repo/secrets/scratch/a", &allow_on_top)
            .await
            .allowed()
    );
    assert!(
        run(&session, "rm /repo/secrets/a", &allow_on_top)
            .await
            .denied()
    );
    let deny_on_top = stack(vec![
        capability("file_delete", "/repo/secrets/scratch/*", "allow"),
        capability("file_delete", "/repo/secrets/*", "deny"),
    ]);
    assert!(
        run(&session, "rm /repo/secrets/scratch/a", &deny_on_top)
            .await
            .denied()
    );
    let network = stack(vec![
        capability("network_outbound", "https://host.example/*", "deny"),
        capability("network_outbound", "https://host.example/public/*", "allow"),
    ]);
    assert!(
        run(&session, "curl https://host.example/public/a", &network)
            .await
            .allowed()
    );
    assert!(
        run(&session, "curl https://host.example/private/a", &network)
            .await
            .denied()
    );
    let command_on_top = stack(vec![
        capability("network_outbound", "https://host.example/*", "deny"),
        json!({ "permission": "bash", "pattern": "curl https://host.example/status", "action": "allow" }),
    ]);
    assert!(
        run(
            &session,
            "curl https://host.example/status",
            &command_on_top
        )
        .await
        .allowed()
    );
}

#[tokio::test]
async fn a_command_with_an_unknown_target_is_refused_under_a_targeted_deny() {
    let _guard = lock().await;
    let session = under("shell-target-unknown", json!([]));
    let targeted = stack(vec![
        capability("file_delete", "/repo/secrets/*", "deny"),
        capability("network_outbound", "https://host.example/*", "deny"),
    ]);
    for command in [
        "rm $f",
        "rm /repo/other/a $f",
        "rm /repo/sec*/a",
        "curl $URL",
        "curl host.example/x",
        "git push origin main",
    ] {
        let outcome = run(&session, command, &targeted).await;
        assert!(outcome.denied(), "{command}: {outcome:?}");
    }
}

#[tokio::test]
async fn unknown_targets_keep_the_earlier_decision_without_a_targeted_deny() {
    let _guard = lock().await;
    let session = under("shell-target-unknown-allow", json!([]));
    let targeted = stack(vec![
        capability("file_delete", "/repo/secrets/*", "allow"),
        capability("network_outbound", "https://host.example/*", "ask"),
    ]);
    let untargeted = stack(Vec::new());
    for command in [
        "rm $f",
        "rm /repo/other/a $f",
        "rm /repo/sec*/a",
        "curl $URL",
        "git push origin main",
    ] {
        let with_rule = run(&session, command, &targeted).await;
        let without_rule = run(&session, command, &untargeted).await;
        assert_eq!(
            (
                with_rule.allowed(),
                with_rule.denied(),
                with_rule.prompted().is_some()
            ),
            (
                without_rule.allowed(),
                without_rule.denied(),
                without_rule.prompted().is_some()
            ),
            "{command}"
        );
    }
}

#[tokio::test]
async fn an_everything_rule_still_asks_for_a_targeted_command() {
    let _guard = lock().await;
    let session = under("shell-target-ask", json!([]));
    let rules = stack(vec![capability("network_outbound", "*", "ask")]);
    assert_eq!(
        run(&session, "curl https://host.example/x", &rules)
            .await
            .prompted(),
        Some("capability:network_outbound")
    );
}
