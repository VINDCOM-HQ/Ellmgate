use serde_json::{Value, json};

use super::*;
use crate::{id_mint, project, session};

struct Tree {
    _scratch: ellmgate_safe_remove::ScratchDir,
    state: AppState,
    directory: String,
}

fn tree(name: &str) -> Tree {
    let scratch =
        ellmgate_safe_remove::ScratchDir::new(name).unwrap_or_else(|error| panic!("{error}"));
    let state = AppState {
        client: reqwest::Client::new(),
        storage: crate::storage::Storage::at(scratch.path().join("storage")),
    };
    let directory = scratch.path().to_string_lossy().into_owned();
    Tree {
        _scratch: scratch,
        state,
        directory,
    }
}

impl Tree {
    fn session(&self, parent: Option<&str>) -> String {
        let project = project::resolve_project_id(&self.directory);
        let record =
            session::create_session(&self.state, &self.directory, &project, parent, None, None);
        record["id"].as_str().unwrap_or_default().to_string()
    }

    fn turn(&self, session_id: &str, agent: &str, cost: f64, steps: &[u64]) {
        let message_id = id_mint::mint_string(id_mint::EidKind::Message);
        session::update_message(
            &self.state,
            &self.directory,
            &json!({ "id": message_id, "sessionId": session_id, "role": "assistant", "agent": agent, "cost": cost, "tokens": { "input": 999_999 } }),
        );
        for input in steps {
            session::update_part(
                &self.state,
                &self.directory,
                &json!({
                    "id": id_mint::mint_string(id_mint::EidKind::Block),
                    "messageId": message_id,
                    "sessionId": session_id,
                    "type": "step-finish",
                    "tokens": { "input": input, "output": 1, "reasoning": 0, "cache": { "read": 2, "write": 0 } },
                    "cost": 0,
                }),
                None,
            );
        }
    }

    fn usage(&self, session_id: &str) -> Value {
        session::session_record(&self.state, &self.directory, session_id)
            .map(|record| record["usage"].clone())
            .unwrap_or(Value::Null)
    }
}

fn input(totals: &Value) -> u64 {
    totals["tokens"]["input"].as_u64().unwrap_or_default()
}

fn cost(totals: &Value) -> f64 {
    totals["cost"].as_f64().unwrap_or_default()
}

#[test]
fn own_usage_sums_every_step_of_every_turn() {
    let tree = tree("usage-own");
    let root = tree.session(None);
    tree.turn(&root, "build", 0.5, &[10, 20]);
    tree.turn(&root, "build", 0.25, &[30]);
    roll_up(&tree.state, &tree.directory, &root);
    let usage = tree.usage(&root);
    assert_eq!(input(&usage["own"]), 60, "{usage}");
    assert_eq!(usage["own"]["tokens"]["output"], 3, "{usage}");
    assert_eq!(usage["own"]["tokens"]["cache"]["read"], 6, "{usage}");
    assert!((cost(&usage["own"]) - 0.75).abs() < 1e-9, "{usage}");
    assert_eq!(usage["own"], usage["subtree"]);
}

#[test]
fn a_child_rolls_up_through_its_parent_to_the_root() {
    let tree = tree("usage-chain");
    let root = tree.session(None);
    let child = tree.session(Some(&root));
    let grandchild = tree.session(Some(&child));
    tree.turn(&root, "build", 1.0, &[100]);
    tree.turn(&child, "general", 0.5, &[10]);
    tree.turn(&grandchild, "explore", 0.25, &[1]);
    roll_up(&tree.state, &tree.directory, &grandchild);
    let root_usage = tree.usage(&root);
    assert_eq!(input(&root_usage["subtree"]), 111, "{root_usage}");
    assert!((cost(&root_usage["subtree"]) - 1.75).abs() < 1e-9);
    assert_eq!(input(&tree.usage(&child)["subtree"]), 11);
    assert_eq!(input(&tree.usage(&child)["own"]), 10);
    let by_persona = &root_usage["byPersona"];
    assert_eq!(input(&by_persona["build"]), 100, "{by_persona}");
    assert_eq!(input(&by_persona["general"]), 10, "{by_persona}");
    assert_eq!(input(&by_persona["explore"]), 1, "{by_persona}");
}

#[test]
fn rolling_up_again_never_counts_twice() {
    let tree = tree("usage-idempotent");
    let root = tree.session(None);
    let first = tree.session(Some(&root));
    let second = tree.session(Some(&root));
    tree.turn(&first, "general", 0.0, &[5]);
    tree.turn(&second, "general", 0.0, &[7]);
    roll_up(&tree.state, &tree.directory, &first);
    roll_up(&tree.state, &tree.directory, &second);
    roll_up(&tree.state, &tree.directory, &first);
    roll_up(&tree.state, &tree.directory, &root);
    let usage = tree.usage(&root);
    assert_eq!(input(&usage["subtree"]), 12, "{usage}");
    assert_eq!(input(&usage["byPersona"]["general"]), 12, "{usage}");
    tree.turn(&second, "general", 0.0, &[3]);
    roll_up(&tree.state, &tree.directory, &second);
    assert_eq!(input(&tree.usage(&root)["subtree"]), 15);
}

#[test]
fn a_missing_session_is_ignored() {
    let tree = tree("usage-missing");
    roll_up(&tree.state, &tree.directory, "ses_missing");
    assert_eq!(tree.usage("ses_missing"), Value::Null);
}
