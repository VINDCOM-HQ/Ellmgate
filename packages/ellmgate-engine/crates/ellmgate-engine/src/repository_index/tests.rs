use std::path::{Path, PathBuf};

use serde_json::Value;

use super::*;

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let mut nonce = [0u8; 8];
        getrandom::getrandom(&mut nonce).unwrap();
        let root =
            std::env::temp_dir().join(format!("ellmgate-repository-index-{}", hex::encode(nonce)));
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("Cargo.toml"), "[workspace]").unwrap();
        Self(dunce::canonicalize(root).unwrap())
    }

    fn write(&self, file: &str, contents: &str) {
        std::fs::write(self.0.join(file), contents).unwrap();
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn build(root: &Path, previous: Option<&Inventory>) -> anyhow::Result<Inventory> {
    inventory::build(root, previous, &CancellationToken::new())
}

fn hits(output: &str) -> Vec<Value> {
    let result: Value = serde_json::from_str(output).unwrap();
    result["matches"].as_array().unwrap().clone()
}

#[test]
fn registered_grammars_extract_the_same_symbol_across_languages() {
    for (file, source) in [
        ("file.sh", "function inspect() { echo test; }"),
        ("file.c", "void inspect(void) {}"),
        ("file.cpp", "void inspect() {}"),
        ("file.cs", "class Example { void inspect() {} }"),
        ("file.go", "package example\nfunc inspect() {}"),
        ("File.java", "class File { void inspect() {} }"),
        ("file.js", "function inspect() {}"),
        ("file.php", "<?php function inspect() {}"),
        ("file.py", "def inspect():\n  return None\n"),
        ("file.rb", "def inspect\nend\n"),
        ("file.rs", "fn inspect() {}"),
        ("file.ts", "function inspect(): void {}"),
        ("file.tsx", "function inspect() { return <div />; }"),
    ] {
        let tags = languages::extract(Path::new(file), source.as_bytes()).unwrap();
        assert!(
            tags.iter()
                .any(|tag| tag.name == "inspect" && tag.kind == "function"),
            "{file}: {tags:?}"
        );
    }
}

#[test]
fn unknown_languages_show_paths_and_symbol_queries_obey_the_current_policy() {
    let fixture = Fixture::new();
    fixture.write("src/main.rs", "fn lookup_here() {}\n");
    fixture.write("src/lookup_custom.unknown", "opaque\n");
    fixture.write("src/deny.rs", "fn lookup_denied() {}\n");
    std::fs::create_dir(fixture.0.join(".git")).unwrap();
    std::fs::create_dir(fixture.0.join(".hg")).unwrap();
    fixture.write(".git/lookup_history", "history\n");
    fixture.write(".hg/lookup_history", "history\n");
    fixture.write(".gitignore", "lookup_generated.rs\n");
    fixture.write("lookup_generated.rs", "fn lookup_generated() {}\n");

    let index = build(&fixture.0, None).unwrap();
    let result = hits(
        &index
            .lookup(
                "lookup",
                Path::new(""),
                &CancellationToken::new(),
                |path, _| path != "src/deny.rs",
            )
            .unwrap(),
    );
    assert!(result.iter().any(|row| row["name"] == "lookup_here"));
    assert!(
        result
            .iter()
            .any(|row| row["path"] == "src/lookup_custom.unknown")
    );
    assert!(result.iter().all(|row| {
        let path = row["path"].as_str().unwrap();
        !path.starts_with(".git/")
            && !path.starts_with(".hg/")
            && !path.contains("deny.rs")
            && !path.contains("lookup_generated.rs")
    }));
    let revoked = index
        .lookup(
            "lookup_here",
            Path::new(""),
            &CancellationToken::new(),
            |path, _| path != "src/main.rs",
        )
        .unwrap();
    assert!(hits(&revoked).is_empty());
}

#[test]
fn an_incremental_rebuild_replaces_changed_symbols_and_drops_deleted_paths() {
    let fixture = Fixture::new();
    fixture.write("src/change.rs", "fn old_symbol() {}\n");
    fixture.write("src/gone.rs", "fn removed_symbol() {}\n");
    let first = build(&fixture.0, None).unwrap();

    fixture.write("src/change.rs", "fn replacement_symbol() {}\n");
    std::fs::remove_file(fixture.0.join("src/gone.rs")).unwrap();
    let next = build(&fixture.0, Some(&first)).unwrap();

    let query = |name| {
        hits(
            &next
                .lookup(name, Path::new(""), &CancellationToken::new(), |_, _| true)
                .unwrap(),
        )
    };
    assert!(query("old_symbol").is_empty());
    assert!(query("gone.rs").is_empty());
    assert!(
        query("replacement_symbol")
            .iter()
            .any(|row| row["line"] == 1)
    );
}

#[test]
fn output_is_bounded_and_lookup_rejects_directory_traversal() {
    let fixture = Fixture::new();
    for index in 0..35 {
        fixture.write(&format!("src/search{index}.rs"), "fn search() {}\n");
    }
    let index = build(&fixture.0, None).unwrap();
    let output = index
        .lookup(
            "search",
            Path::new("src"),
            &CancellationToken::new(),
            |_, _| true,
        )
        .unwrap();
    let parsed: Value = serde_json::from_str(&output).unwrap();
    assert!(output.len() <= 3072);
    assert_eq!(parsed["matches"].as_array().unwrap().len(), 20);
    assert_eq!(parsed["truncated"], true);
    assert!(!inventory::valid_folder(Path::new("../outside")));
}

#[tokio::test]
async fn model_work_waits_for_the_workspace_snapshot() {
    let _cache = TEST_CACHE_GUARD.lock().await;
    let fixture = Fixture::new();
    fixture.write("src/index.rs", "fn model_gate_example() {}\n");
    let directory = fixture.0.to_str().unwrap().to_owned();
    let slot = slot_for(&fixture.0).unwrap();
    let held = slot.snapshot.lock().await;
    let (sent, mut observed) = tokio::sync::oneshot::channel();
    let ready_directory = directory.clone();
    let task = tokio::spawn(async move {
        wait_for_model(&ready_directory, &CancellationToken::new())
            .await
            .unwrap();
        sent.send(()).unwrap();
    });

    tokio::task::yield_now().await;
    assert!(matches!(
        observed.try_recv(),
        Err(tokio::sync::oneshot::error::TryRecvError::Empty)
    ));
    drop(held);
    observed.await.unwrap();
    task.await.unwrap();
    assert!(slot.snapshot.lock().await.is_some());
}

#[tokio::test]
async fn cancellation_refuses_a_model_waiting_for_the_index() {
    let _cache = TEST_CACHE_GUARD.lock().await;
    let fixture = Fixture::new();
    let directory = fixture.0.to_str().unwrap();
    let slot = slot_for(&fixture.0).unwrap();
    let _held = slot.snapshot.lock().await;
    let cancel = CancellationToken::new();
    let waiting = wait_for_model(directory, &cancel);
    tokio::pin!(waiting);
    tokio::select! {
        biased;
        result = &mut waiting => panic!("Model wait ended before cancellation: {result:?}"),
        () = tokio::task::yield_now() => {}
    }
    cancel.cancel();
    let result = waiting.await;
    assert!(result.is_err());
}

#[test]
fn hard_links_stay_in_the_path_inventory_without_reading_the_target_contents() {
    let fixture = Fixture::new();
    let outside = Fixture::new();
    outside.write("target.rs", "fn outside_symbol() {}");
    std::fs::hard_link(outside.0.join("target.rs"), fixture.0.join("src/alias.rs")).unwrap();
    let index = build(&fixture.0, None).unwrap();
    let query = |name| {
        hits(
            &index
                .lookup(name, Path::new(""), &CancellationToken::new(), |_, _| true)
                .unwrap(),
        )
    };
    assert!(
        query("alias.rs")
            .iter()
            .any(|hit| hit["path"] == "src/alias.rs")
    );
    assert!(query("outside_symbol").is_empty());
}

#[test]
fn related_imports_are_resolved_only_to_authorized_inventory_paths() {
    let fixture = Fixture::new();
    fixture.write(
        "src/index.ts",
        "import { read } from './other';\nfunction lookup_here() { read(); }",
    );
    fixture.write("src/other.ts", "export function read() {}");
    let index = build(&fixture.0, None).unwrap();
    let query = |allow_target| {
        hits(
            &index
                .lookup(
                    "lookup_here",
                    Path::new(""),
                    &CancellationToken::new(),
                    |path, _| allow_target || path != "src/other.ts",
                )
                .unwrap(),
        )
    };
    assert!(
        query(true)
            .iter()
            .any(|hit| hit["path"] == "src/other.ts" && hit["kind"] == "related_import")
    );
    assert!(query(false).iter().all(|hit| hit["path"] != "src/other.ts"));
}

#[tokio::test]
async fn a_folder_without_project_or_code_markers_keeps_the_standard_turn_path() {
    let fixture = Fixture::new();
    std::fs::remove_file(fixture.0.join("Cargo.toml")).unwrap();
    fixture.write("notes.txt", "meeting notes");
    let directory = fixture.0.to_str().unwrap();
    assert!(!available(directory));
    let tools = crate::tool_catalog::tool_catalog(&serde_json::json!({}), directory);
    assert!(tools.iter().any(|tool| tool["id"] == "read"));
    assert!(!tools.iter().any(|tool| tool["id"] == NAME));
    wait_for_model(directory, &CancellationToken::new())
        .await
        .unwrap();
}

#[tokio::test]
async fn a_cached_snapshot_is_isolated_by_workspace() {
    let _cache = TEST_CACHE_GUARD.lock().await;
    let first = Fixture::new();
    let second = Fixture::new();
    first.write("src/private.rs", "fn scope_example() {}");
    second.write("src/public.rs", "fn scope_example() {}");
    let original = current(first.0.clone()).await.unwrap();
    let independent = current(second.0.clone()).await.unwrap();
    let matches = |index: &Inventory| {
        hits(
            &index
                .lookup(
                    "scope_example",
                    Path::new(""),
                    &CancellationToken::new(),
                    |_, _| true,
                )
                .unwrap(),
        )
    };
    let original_hits = matches(&original);
    let independent_hits = matches(&independent);
    assert_eq!(original_hits.len(), 1);
    assert_eq!(independent_hits.len(), 1);
    assert_eq!(original_hits[0]["path"], "src/private.rs");
    assert_eq!(independent_hits[0]["path"], "src/public.rs");
}

#[test]
fn ignore_changes_invalidate_previously_indexed_symbols() {
    let fixture = Fixture::new();
    fixture.write("src/sample.rs", "fn removed_from_context() {}");
    let first = build(&fixture.0, None).unwrap();
    let query = |index: &Inventory| {
        hits(
            &index
                .lookup(
                    "removed_from_context",
                    Path::new(""),
                    &CancellationToken::new(),
                    |_, _| true,
                )
                .unwrap(),
        )
    };
    assert_eq!(query(&first).len(), 1);

    fixture.write("src/.gitignore", "sample.rs\n");
    let refreshed = build(&fixture.0, Some(&first)).unwrap();
    assert!(query(&refreshed).is_empty());
}

#[test]
fn a_non_regular_ignore_file_cannot_populate_the_index() {
    let fixture = Fixture::new();
    std::fs::create_dir(fixture.0.join(".gitignore")).unwrap();
    fixture.write("example.rs", "fn hidden_from_context() {}");
    assert!(build(&fixture.0, None).is_err());
}

#[test]
fn ignore_files_use_bounded_regular_file_reads() {
    let fixture = Fixture::new();
    let outside = Fixture::new();
    outside.write("ignore.txt", "example.rs\n");
    let ignore = fixture.0.join(".gitignore");
    std::fs::hard_link(outside.0.join("ignore.txt"), &ignore).unwrap();
    assert!(build(&fixture.0, None).is_err());

    std::fs::remove_file(ignore).unwrap();
    fixture.write(".gitignore", &"a".repeat(65_537));
    assert!(build(&fixture.0, None).is_err());
}

#[test]
fn lookup_uses_its_native_permission_identity() {
    let context = crate::tools::ToolContext {
        session_id: String::new(),
        message_id: String::new(),
        worktree: String::new(),
        cwd: String::new(),
        directory: String::new(),
    };
    let (permission, patterns, _) =
        crate::tools::permission_request(NAME, &json!({ "query": " SYMbol " }), &context).unwrap();
    assert_eq!(patterns, ["symbol"]);
    assert!(crate::tools::permission_request(NAME, &json!({ "query": " " }), &context).is_none());
    let rules = vec![
        json!({"permission": "grep", "pattern": "*", "action": "allow"}),
        json!({"permission": NAME, "pattern": "*", "action": "deny"}),
    ];
    assert_eq!(permission, NAME);
    assert_eq!(
        crate::permission::decide(TargetKind::Text, &permission, &patterns[0], &rules),
        "deny"
    );
}

#[test]
fn lookup_omits_paths_ignored_after_the_snapshot_was_built() {
    let fixture = Fixture::new();
    fixture.write("src/live.rs", "fn omit_after_edit() {}");
    let index = build(&fixture.0, None).unwrap();
    fixture.write(".gitignore", "src/\n");
    let cancelled = CancellationToken::new();
    let output = index
        .lookup(
            "omit_after_edit",
            Path::new(""),
            &cancelled,
            |path, verify| {
                !verify || inventory::visible_now(&fixture.0, Path::new(path), &cancelled)
            },
        )
        .unwrap();
    assert!(hits(&output).is_empty());
}

#[tokio::test]
async fn cancellation_interrupts_lookup_waiting_for_a_snapshot() {
    let _cache = TEST_CACHE_GUARD.lock().await;
    let fixture = Fixture::new();
    let directory = fixture.0.to_str().unwrap();
    let agent = crate::agent_controls::requested_or_default(directory, None, None);
    let cancel = CancellationToken::new();
    hold_snapshot_until(directory, async {
        let input = json!({"query": "example"});
        let result = lookup(directory, &agent, &input, &cancel);
        tokio::pin!(result);
        tokio::select! {
            biased;
            result = &mut result => panic!("Lookup ended before cancellation: {result:?}"),
            () = tokio::task::yield_now() => {}
        }
        cancel.cancel();
        let error = result.await.unwrap_err();
        assert_eq!(error.to_string(), "Repository lookup cancelled");
    })
    .await;
}

#[test]
fn workspaces_can_be_detected_from_project_files_without_git_metadata() {
    for name in [
        "Cargo.toml",
        "package.json",
        "pyproject.toml",
        "go.mod",
        "CMakeLists.txt",
    ] {
        let fixture = Fixture::new();
        std::fs::remove_file(fixture.0.join("Cargo.toml")).unwrap();
        fixture.write(name, "");
        assert_eq!(
            root(fixture.0.to_str().unwrap()),
            Some(fixture.0.clone()),
            "{name}"
        );
        let nested = fixture.0.join("src");
        assert_eq!(root(nested.to_str().unwrap()), Some(nested));
    }
}

#[test]
fn source_control_and_ci_markers_do_not_require_executables() {
    for name in [".git", ".hg", ".svn", ".github", "bamboo-specs"] {
        let fixture = Fixture::new();
        std::fs::remove_file(fixture.0.join("Cargo.toml")).unwrap();
        std::fs::create_dir(fixture.0.join(name)).unwrap();
        assert!(available(fixture.0.to_str().unwrap()), "{name}");
    }
    let fixture = Fixture::new();
    std::fs::remove_file(fixture.0.join("Cargo.toml")).unwrap();
    fixture.write(".git", "gitdir: path-not-read");
    assert!(available(fixture.0.to_str().unwrap()));
}

#[tokio::test]
async fn a_source_only_workspace_includes_paths_without_a_tree_sitter_grammar() {
    let _cache = TEST_CACHE_GUARD.lock().await;
    let fixture = Fixture::new();
    std::fs::remove_file(fixture.0.join("Cargo.toml")).unwrap();
    fixture.write("src/main.lua", "local result = 7");
    let directory = fixture.0.to_str().unwrap();
    let output = lookup(
        directory,
        "build",
        &json!({"query": "main.lua"}),
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert!(
        hits(&output.output)
            .iter()
            .any(|row| row["path"] == "src/main.lua")
    );
}

#[test]
fn source_control_storage_cannot_be_selected_as_a_code_workspace() {
    for name in [".git", ".HG", ".svn"] {
        let fixture = Fixture::new();
        let storage = fixture.0.join(name);
        let nested = storage.join("internal");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(nested.join("hook.sh"), "echo test").unwrap();
        assert!(!available(storage.to_str().unwrap()), "{name}");
        assert!(!available(nested.to_str().unwrap()), "{name}");
    }
}
#[tokio::test]
async fn workspace_activation_builds_the_index_independently_of_mode_permissions() {
    let _cache = TEST_CACHE_GUARD.lock().await;
    let fixture = Fixture::new();
    fixture.write("src/main.rs", "fn activation_example() {}");
    let directory = fixture.0.to_str().unwrap();
    let managed = Fixture::new();
    managed.write(
        "ellmgate.json",
        r#"{"agent":{"plan":{"managed":true,"permission":{"read":"deny"}}}}"#,
    );
    let _managed_dir = crate::enrollment::console::ManagedDirScope::enter(&managed.0);
    let source = fixture.0.join("src/main.rs");
    assert!(can_read(&source, &read_rules(directory, "build")));
    assert!(!can_read(&source, &read_rules(directory, "plan")));
    let slot = slot_for(&fixture.0).unwrap();
    assert!(slot.snapshot.lock().await.is_none());
    warm(directory);

    let snapshot = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            if let Some(index) = slot.snapshot.lock().await.clone() {
                break index;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("workspace activation should start the index without a model turn");
    let output = snapshot
        .lookup(
            "activation_example",
            Path::new(""),
            &CancellationToken::new(),
            |_, _| true,
        )
        .unwrap();
    assert!(
        hits(&output)
            .iter()
            .any(|row| row["name"] == "activation_example")
    );
    let input = json!({"query": "activation_example"});
    let cancel = CancellationToken::new();
    let blocked = lookup(directory, "plan", &input, &cancel).await.unwrap();
    assert!(hits(&blocked.output).is_empty());
    let permitted = lookup(directory, "build", &input, &cancel).await.unwrap();
    assert_eq!(hits(&permitted.output), hits(&output));
}

#[test]
fn lookup_reports_incomplete_parsing_only_for_visible_matches() {
    let fixture = Fixture::new();
    fixture.write("src/oversized.rs", &" ".repeat(256 * 1024 + 1));
    let snapshot = build(&fixture.0, None).unwrap();
    let cancel = CancellationToken::new();
    for visible in [false, true] {
        let output = snapshot
            .lookup("oversized.rs", Path::new(""), &cancel, |_, _| visible)
            .unwrap();
        let result: Value = serde_json::from_str(&output).unwrap();
        assert_eq!(result["partial_index"], visible);
        assert_eq!(
            result["matches"].as_array().unwrap().len(),
            usize::from(visible)
        );
    }
}

#[test]
fn inaccessible_import_candidates_do_not_change_visible_resolution() {
    let fixture = Fixture::new();
    fixture.write(
        "src/index.ts",
        "import { entity } from './target';\nfunction find_visible_import() { return entity; }",
    );
    fixture.write("src/target.ts", "export const entity = 1");
    fixture.write("src/target.js", "export const entity = 2");
    fixture.write("src/target", "another file");
    let snapshot = build(&fixture.0, None).unwrap();
    let cancel = CancellationToken::new();
    let related_paths = |exact: bool, second_extension: bool| {
        let output = snapshot
            .lookup("find_visible_import", Path::new(""), &cancel, |path, _| {
                (exact || path != "src/target") && (second_extension || path != "src/target.js")
            })
            .unwrap();
        hits(&output)
            .into_iter()
            .filter(|hit| hit["kind"] == "related_import")
            .map(|hit| hit["path"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    assert_eq!(related_paths(false, false), ["src/target.ts"]);
    assert!(related_paths(false, true).is_empty());
    assert_eq!(related_paths(true, true), ["src/target"]);
}
