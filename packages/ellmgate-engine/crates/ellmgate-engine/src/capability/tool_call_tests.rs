use serde_json::json;

use super::Capability;
use super::tool_call::tool_effects;
use crate::shell_parser::Intent;
use crate::tools::ToolContext;

fn ctx() -> ToolContext {
    let root =
        crate::test_workspace_guard::physical_temp_dir().join("ellmgate-capability-tool-call");
    let root = root.to_string_lossy().replace('\\', "/");
    ToolContext {
        session_id: String::from("capability-tool-call"),
        message_id: String::new(),
        worktree: root.clone(),
        cwd: root.clone(),
        directory: root,
    }
}

#[test]
fn write_and_edit_change_files() {
    for (name, args) in [
        (
            "write",
            json!({ "filePath": "src/main.rs", "content": "x" }),
        ),
        (
            "edit",
            json!({ "filePath": "src/main.rs", "oldString": "a", "newString": "b" }),
        ),
    ] {
        let effects = tool_effects(name, &args, &ctx()).expect("a file tool has effects");
        assert_eq!(
            effects.capabilities.iter().copied().collect::<Vec<_>>(),
            vec![Capability::FileWrite]
        );
        assert!(
            effects
                .intents
                .iter()
                .any(|intent| matches!(intent, Intent::Write { path } if path == "src/main.rs"))
        );
        assert_eq!(effects.targets, vec![String::from("src/main.rs")]);
    }
}

#[test]
fn apply_patch_deletes_writes_and_moves() {
    let patch = "*** Begin Patch\n*** Add File: added.txt\n+x\n*** Update File: kept.txt\n@@\n-a\n+b\n*** Update File: old.txt\n*** Move to: new.txt\n@@\n-a\n+b\n*** Delete File: gone.env\n*** End Patch";
    let effects = tool_effects("apply_patch", &json!({ "patchText": patch }), &ctx())
        .expect("a patch has effects");
    assert!(effects.capabilities.contains(&Capability::FileWrite));
    assert!(effects.capabilities.contains(&Capability::FileDelete));
    for written in ["added.txt", "kept.txt", "new.txt"] {
        assert!(
            effects
                .intents
                .iter()
                .any(|intent| matches!(intent, Intent::Write { path } if path == written)),
            "{written}"
        );
    }
    for deleted in ["gone.env", "old.txt"] {
        assert!(
            effects
                .intents
                .iter()
                .any(|intent| matches!(intent, Intent::Delete { path, .. } if path == deleted)),
            "{deleted}"
        );
    }
}

#[test]
fn a_patch_that_only_adds_and_updates_never_deletes() {
    let patch = "*** Begin Patch\n*** Add File: added.txt\n+x\n*** End Patch";
    let effects = tool_effects("apply_patch", &json!({ "patchText": patch }), &ctx())
        .expect("a patch has effects");
    assert!(!effects.capabilities.contains(&Capability::FileDelete));
}

#[test]
fn webfetch_is_outbound_network() {
    let effects = tool_effects(
        "webfetch",
        &json!({ "url": "https://example.com/a" }),
        &ctx(),
    )
    .expect("webfetch has effects");
    assert_eq!(
        effects.capabilities.iter().copied().collect::<Vec<_>>(),
        vec![Capability::NetworkOutbound]
    );
    assert!(effects.intents.iter().any(|intent| matches!(intent, Intent::Network { url: Some(url), .. } if url == "https://example.com/a")));
}

#[test]
fn websearch_is_outbound_network_to_every_search() {
    let effects = tool_effects("websearch", &json!({ "query": "rust" }), &ctx())
        .expect("websearch has effects");
    assert_eq!(
        effects.capabilities.iter().copied().collect::<Vec<_>>(),
        vec![Capability::NetworkOutbound]
    );
    assert_eq!(effects.targets, vec![String::new()]);
    assert!(
        effects.intents.iter().any(
            |intent| matches!(intent, Intent::Network { url: Some(url), .. } if url.is_empty())
        )
    );
}

#[test]
fn read_only_tools_change_nothing() {
    for (name, args) in [
        ("read", json!({ "filePath": "notes.txt" })),
        ("glob", json!({ "pattern": "**/*.rs" })),
        ("grep", json!({ "pattern": "fn main" })),
        ("list", json!({})),
        ("todowrite", json!({ "todos": [] })),
    ] {
        let capabilities = tool_effects(name, &args, &ctx())
            .map(|effects| effects.capabilities)
            .unwrap_or_default();
        assert!(capabilities.is_empty(), "{name}: {capabilities:?}");
    }
}

#[test]
fn the_read_tool_reports_what_it_reads() {
    let effects = tool_effects("read", &json!({ "filePath": "config/prod.env" }), &ctx())
        .expect("read has effects");
    assert!(effects.intents.iter().any(
        |intent| matches!(intent, Intent::Read { path } if path.ends_with("config/prod.env"))
    ));
}
