use serde_json::{Value, json};

use super::super::test_support::{Outcome, settle, under};

const BASH: &str = "/bin/bash";

fn base() -> Value {
    json!({ "permission": "*", "pattern": "*", "action": "allow" })
}

fn organisation(position: u64, rule: Value) -> Value {
    let mut fields = rule.as_object().cloned().unwrap_or_default();
    fields.insert(String::from("managed"), Value::Bool(true));
    fields.insert(String::from("position"), Value::from(position));
    Value::Object(fields)
}

fn stack(rules: Vec<Value>) -> Vec<Value> {
    let ordered: Vec<Value> = rules
        .into_iter()
        .enumerate()
        .map(|(index, rule)| organisation(u64::try_from(index).unwrap_or(u64::MAX) + 1, rule))
        .collect();
    std::iter::once(base()).chain(ordered).collect()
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

async fn lock() -> tokio::sync::MutexGuard<'static, ()> {
    crate::denial_tracker::denial_tracker_test_lock()
        .lock()
        .await
}

fn cfg_write(action: &str) -> Value {
    json!({ "permission": "*", "pattern": "*", "intent": "write", "pathPattern": "*.cfg", "action": action })
}

#[tokio::test]
async fn the_top_intent_rule_decides_a_write_whatever_its_action() {
    let _guard = lock().await;
    let allow_on_top = stack(vec![cfg_write("deny"), cfg_write("allow")]);
    assert!(
        run("order-env-allow", "echo x > app.cfg", &allow_on_top)
            .await
            .allowed()
    );
    let deny_on_top = stack(vec![cfg_write("allow"), cfg_write("deny")]);
    assert!(
        run("order-env-deny", "echo x > app.cfg", &deny_on_top)
            .await
            .denied()
    );
}

#[tokio::test]
async fn a_tool_rule_on_top_decides_over_a_capability_rule_below_and_back() {
    let _guard = lock().await;
    let push = json!({ "permission": "bash", "pattern": "git push *", "action": "allow" });
    let destructive =
        json!({ "permission": "capability:git_destructive", "pattern": "*", "action": "deny" });
    let allow_on_top = stack(vec![destructive.clone(), push.clone()]);
    assert!(
        run("order-push-allow", "git push --force", &allow_on_top)
            .await
            .allowed()
    );
    let deny_on_top = stack(vec![push, destructive]);
    assert!(
        run("order-push-deny", "git push --force", &deny_on_top)
            .await
            .denied()
    );
}

#[tokio::test]
async fn a_mixed_stack_is_one_ordered_list() {
    let _guard = lock().await;
    let delete_everything = json!({ "permission": "*", "pattern": "*", "intent": "delete", "pathPattern": "*", "action": "deny" });
    let delete_capability =
        json!({ "permission": "capability:file_delete", "pattern": "*", "action": "allow" });
    let temporary = json!({ "permission": "bash", "pattern": "rm *.tmp", "action": "deny" });
    let rules = stack(vec![
        delete_everything.clone(),
        delete_capability.clone(),
        temporary.clone(),
    ]);
    assert!(run("mixed-tmp", "rm a.tmp", &rules).await.denied());
    assert!(run("mixed-log", "rm a.log", &rules).await.allowed());
    let reversed = stack(vec![temporary, delete_capability, delete_everything]);
    assert!(run("mixed-reversed", "rm a.log", &reversed).await.denied());
}

#[tokio::test]
async fn each_effect_of_a_compound_command_is_decided_on_its_own() {
    let _guard = lock().await;
    let delete_everything = json!({ "permission": "*", "pattern": "*", "intent": "delete", "pathPattern": "*", "action": "deny" });
    let rules = stack(vec![delete_everything, cfg_write("allow")]);
    assert!(
        run("compound", "echo x > app.cfg && rm -rf build", &rules)
            .await
            .denied()
    );
    assert!(
        run("compound-write", "echo x > app.cfg", &rules)
            .await
            .allowed()
    );
}

#[tokio::test]
async fn a_control_deny_is_not_overridden_by_a_top_custom_allow() {
    let _guard = lock().await;
    let session = under(
        "order-control",
        json!([{ "id": "no_delete", "version": 1 }]),
    );
    let rules = stack(vec![
        json!({ "permission": "bash", "pattern": "rm *", "action": "allow" }),
        json!({ "permission": "capability:file_delete", "pattern": "*", "action": "allow" }),
    ]);
    assert!(run(&session, "rm a.log", &rules).await.denied());
}

#[test]
fn rules_without_a_delivered_position_keep_the_old_combination() {
    let rules = vec![
        base(),
        json!({ "permission": "bash", "pattern": "git push *", "action": "allow" }),
        json!({ "permission": "capability:git_destructive", "pattern": "*", "action": "deny" }),
    ];
    let capabilities = [crate::capability::Capability::GitDestructive]
        .into_iter()
        .collect();
    let decided = super::decide(
        &super::Action {
            kind: crate::permission::TargetKind::Text,
            permission: "bash",
            patterns: &[String::from("git push --force")],
            capability_targets: &super::CapabilityTargets::new(),
            capabilities: &capabilities,
            intents: &[],
        },
        &rules,
    );
    assert_eq!(decided, super::Precedence::default());
}

#[tokio::test]
async fn a_built_in_protection_is_fixed_whatever_the_organisation_allows() {
    let _guard = lock().await;
    let allow_every_write = json!({ "permission": "*", "pattern": "*", "intent": "write", "pathPattern": "*", "action": "allow" });
    let rules = stack(vec![allow_every_write]);
    assert!(
        run("built-in-pypirc", "echo x > .pypirc", &rules)
            .await
            .denied()
    );
    assert_eq!(
        run("built-in-env", "echo x > .env", &rules)
            .await
            .prompted(),
        Some("secret_file_write")
    );
    assert_eq!(
        run("built-in-npmrc", "echo x > .npmrc", &rules)
            .await
            .prompted(),
        Some("secret_file_write")
    );
    assert!(
        run("built-in-git", "echo x > .git/config", &rules)
            .await
            .denied()
    );
    assert!(
        !run("built-in-other", "echo x > notes.txt", &rules)
            .await
            .denied()
    );
}
