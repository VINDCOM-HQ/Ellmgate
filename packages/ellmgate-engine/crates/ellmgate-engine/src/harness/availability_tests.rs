use serde_json::json;

use super::*;

fn availability() -> Availability {
    Availability::from_managed(
        Some(&json!({
            "hr-helper": { "managed": true, "apps": ["desktop"] },
            "everywhere": { "managed": true },
            "local-claim": { "apps": ["desktop"] }
        })),
        Some(
            &json!({ "plan": ["vscode"], "orchestrator": ["desktop", "tui"], "title": ["vscode"] }),
        ),
    )
}

fn agent(name: &str, native: bool, hidden: bool) -> Value {
    json!({ "name": name, "native": native, "hidden": hidden })
}

#[test]
fn a_built_in_follows_the_agent_availability_list() {
    let availability = availability();
    let plan = agent("plan", true, false);
    assert!(availability.offers(&plan, Some(ClientApp::Vscode)));
    assert!(!availability.offers(&plan, Some(ClientApp::Tui)));
    let orchestrator = agent("orchestrator", true, false);
    assert!(availability.offers(&orchestrator, Some(ClientApp::Tui)));
    assert!(!availability.offers(&orchestrator, Some(ClientApp::Bots)));
    assert!(availability.offers(&agent("build", true, false), Some(ClientApp::Bots)));
}

#[test]
fn a_persona_follows_its_own_apps() {
    let availability = availability();
    let helper = agent("hr-helper", false, false);
    assert!(availability.offers(&helper, Some(ClientApp::Desktop)));
    assert!(!availability.offers(&helper, Some(ClientApp::Vscode)));
    assert!(availability.offers(&agent("everywhere", false, false), Some(ClientApp::Vscode)));
}

#[test]
fn apps_on_an_entry_not_marked_managed_are_ignored() {
    let availability = availability();
    assert!(availability.offers(&agent("local-claim", false, false), Some(ClientApp::Tui)));
}

#[test]
fn hidden_built_ins_are_never_withheld() {
    let availability = availability();
    assert!(availability.offers(&agent("title", true, true), Some(ClientApp::Tui)));
}

#[test]
fn an_unknown_app_gets_no_restricted_agent() {
    let availability = availability();
    assert!(!availability.offers(&agent("plan", true, false), None));
    assert!(availability.offers(&agent("build", true, false), None));
}

#[test]
fn offered_keeps_the_list_order() {
    let availability = availability();
    let agents = vec![
        agent("build", true, false),
        agent("plan", true, false),
        agent("hr-helper", false, false),
        agent("explore", true, false),
    ];
    let names: Vec<String> = availability
        .offered(agents, Some(ClientApp::Desktop))
        .iter()
        .filter_map(|agent| agent["name"].as_str().map(str::to_string))
        .collect();
    assert_eq!(names, vec!["build", "hr-helper", "explore"]);
}

#[test]
fn the_refusal_names_the_agent_and_is_bounded() {
    assert!(refusal_message("plan").contains("plan"));
    let long = "a".repeat(500);
    assert!(refusal_message(&long).chars().count() < 300);
}
