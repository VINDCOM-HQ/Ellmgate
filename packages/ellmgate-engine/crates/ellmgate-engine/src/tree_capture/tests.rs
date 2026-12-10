use std::fs;
use std::path::{Path, PathBuf};

use ellmgate_safe_remove::ScratchDir;
use serde_json::Value;

use super::*;

struct Bench {
    _scratch: ScratchDir,
    root: PathBuf,
    workspace: Workspace,
}

impl Bench {
    fn new(label: &str) -> Self {
        Self::scoped(label, WHOLE_TREE)
    }

    fn scoped(label: &str, pathspec: &str) -> Self {
        let scratch = ScratchDir::new(&format!("ellmgate-snapshot-{label}"))
            .unwrap_or_else(|error| panic!("{error}"));
        let root = dunce::simplified(&scratch.path().join("work")).to_path_buf();
        fs::create_dir_all(&root).unwrap_or_else(|error| panic!("{error}"));
        let workspace = Workspace::at(scratch.path().join("store"), root.clone(), pathspec);
        Self {
            _scratch: scratch,
            root,
            workspace,
        }
    }

    fn put(&self, relative: &str, content: &[u8]) {
        let path = self.root.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap_or_else(|error| panic!("{error}"));
        }
        fs::write(path, content).unwrap_or_else(|error| panic!("{error}"));
    }

    fn text(&self, relative: &str) -> Option<String> {
        fs::read_to_string(self.root.join(relative)).ok()
    }

    fn absolute(&self, relative: &str) -> String {
        forward_slashes(&self.root.join(relative))
    }

    fn capture(&self) -> String {
        self.workspace
            .capture()
            .unwrap_or_else(|| panic!("snapshot capture failed"))
    }

    fn in_namespace(label: &str) -> (Self, PathBuf) {
        let scratch = ScratchDir::new(&format!("ellmgate-snapshot-{label}"))
            .unwrap_or_else(|error| panic!("{error}"));
        let root = dunce::simplified(&scratch.path().join("work")).to_path_buf();
        fs::create_dir_all(&root).unwrap_or_else(|error| panic!("{error}"));
        let capture_root = scratch.path().join("tree-capture").join("local");
        let workspace = Workspace::at(
            store_location(&capture_root, PROJECT),
            root.clone(),
            WHOLE_TREE,
        );
        (
            Self {
                _scratch: scratch,
                root,
                workspace,
            },
            capture_root,
        )
    }
}

const PROJECT: &str = "0123456789abcdef0123456789abcdef01234567";

fn sorted(mut files: Vec<String>) -> Vec<String> {
    files.sort();
    files
}

#[test]
fn capture_is_stable_for_identical_content_and_changes_with_edits() {
    let bench = Bench::new("stable");
    bench.put("src/lib.rs", b"one\n");
    let first = bench.capture();
    assert!(is_object_name(&first));
    assert_eq!(bench.capture(), first);
    bench.put("src/lib.rs", b"two\n");
    assert_ne!(bench.capture(), first);
}

#[test]
fn changed_since_lists_edited_created_and_deleted_files_as_absolute_paths() {
    let bench = Bench::new("changed");
    bench.put("keep.txt", b"same\n");
    bench.put("edit.txt", b"before\n");
    bench.put("gone.txt", b"bye\n");
    let tree = bench.capture();
    bench.put("edit.txt", b"after\n");
    bench.put("nested/new.txt", b"hello\n");
    fs::remove_file(bench.root.join("gone.txt")).unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(
        sorted(bench.workspace.changed_since(&tree)),
        sorted(vec![
            bench.absolute("edit.txt"),
            bench.absolute("gone.txt"),
            bench.absolute("nested/new.txt"),
        ])
    );
}

#[test]
fn secrets_and_dependency_folders_never_enter_the_store() {
    let bench = Bench::new("excludes");
    bench.put("app.ts", b"code\n");
    let tree = bench.capture();
    bench.put(".env", b"TOKEN=secret\n");
    bench.put("deploy.pem", b"key material\n");
    bench.put("node_modules/pkg/index.js", b"dep\n");
    bench.put(".env.example", b"TOKEN=\n");
    assert_eq!(
        bench.workspace.changed_since(&tree),
        vec![bench.absolute(".env.example")]
    );
    assert!(store::excludes().lines().any(|line| line == ".env"));
}

#[test]
fn bring_back_restores_edits_removes_created_files_and_recreates_deleted_ones() {
    let bench = Bench::new("revert");
    bench.put("edit.txt", b"original\n");
    bench.put("gone.txt", b"keep me\n");
    let tree = bench.capture();
    bench.put("edit.txt", b"changed\n");
    bench.put("created.txt", b"new\n");
    fs::remove_file(bench.root.join("gone.txt")).unwrap_or_else(|error| panic!("{error}"));
    let files = bench.workspace.changed_since(&tree);
    let result = bench
        .workspace
        .bring_back(&[ChangedFiles { hash: tree, files }]);
    assert!(result.ok, "{:?}", result.failed);
    assert_eq!(bench.text("edit.txt").as_deref(), Some("original\n"));
    assert_eq!(bench.text("gone.txt").as_deref(), Some("keep me\n"));
    assert_eq!(bench.text("created.txt"), None);
}

#[test]
fn the_earliest_patch_decides_a_file_that_changed_in_several_steps() {
    let bench = Bench::new("earliest");
    bench.put("story.txt", b"draft one\n");
    let first = bench.capture();
    bench.put("story.txt", b"draft two\n");
    let second = bench.capture();
    bench.put("story.txt", b"draft three\n");
    let file = vec![bench.absolute("story.txt")];
    let result = bench.workspace.bring_back(&[
        ChangedFiles {
            hash: first,
            files: file.clone(),
        },
        ChangedFiles {
            hash: second,
            files: file,
        },
    ]);
    assert!(result.ok, "{:?}", result.failed);
    assert_eq!(bench.text("story.txt").as_deref(), Some("draft one\n"));
}

#[test]
fn bracketed_route_file_names_are_restored_literally() {
    let bench = Bench::new("literal");
    bench.put("routes/[id].tsx", b"page\n");
    bench.put("routes/i.tsx", b"other\n");
    let tree = bench.capture();
    bench.put("routes/[id].tsx", b"edited\n");
    bench.put("routes/i.tsx", b"untouched edit\n");
    let result = bench.workspace.bring_back(&[ChangedFiles {
        hash: tree,
        files: vec![bench.absolute("routes/[id].tsx")],
    }]);
    assert!(result.ok, "{:?}", result.failed);
    assert_eq!(bench.text("routes/[id].tsx").as_deref(), Some("page\n"));
    assert_eq!(
        bench.text("routes/i.tsx").as_deref(),
        Some("untouched edit\n")
    );
}

#[test]
fn an_unusable_snapshot_reference_fails_without_deleting_anything() {
    let bench = Bench::new("badref");
    bench.put("work.txt", b"precious\n");
    let result = bench.workspace.bring_back(&[ChangedFiles {
        hash: String::from("--output=/tmp/x"),
        files: vec![bench.absolute("work.txt")],
    }]);
    assert!(!result.ok);
    assert_eq!(result.failed[0].1, UNKNOWN_SNAPSHOT);
    assert_eq!(bench.text("work.txt").as_deref(), Some("precious\n"));
}

#[test]
fn a_snapshot_missing_from_the_store_fails_without_deleting_anything() {
    let bench = Bench::new("lostref");
    bench.put("work.txt", b"precious\n");
    bench.put("notes/plan.md", b"keep\n");
    bench.capture();
    let lost = "0123456789abcdef0123456789abcdef01234567".to_string();
    let result = bench.workspace.bring_back(&[ChangedFiles {
        hash: lost,
        files: vec![bench.absolute("work.txt"), bench.absolute("notes/plan.md")],
    }]);
    assert!(!result.ok);
    assert_eq!(result.failed.len(), 2);
    assert!(result.failed.iter().all(|(_, why)| why == MISSING_SNAPSHOT));
    assert_eq!(bench.text("work.txt").as_deref(), Some("precious\n"));
    assert_eq!(bench.text("notes/plan.md").as_deref(), Some("keep\n"));
}

#[test]
fn files_outside_the_project_are_reported_not_touched() {
    let bench = Bench::new("outside");
    bench.put("a.txt", b"a\n");
    let tree = bench.capture();
    let outside = forward_slashes(&bench.root.join("..").join("elsewhere.txt"));
    let result = bench.workspace.bring_back(&[ChangedFiles {
        hash: tree,
        files: vec![outside.clone()],
    }]);
    assert_eq!(
        result.failed,
        vec![(outside, String::from(OUTSIDE_PROJECT))]
    );
}

fn entry<'a>(entries: &'a [Value], file: &str) -> &'a Value {
    entries
        .iter()
        .find(|entry| entry["file"] == file)
        .unwrap_or_else(|| panic!("no diff entry for {file}"))
}

#[test]
fn compare_reports_status_content_and_line_counts() {
    let bench = Bench::new("compare");
    bench.put("edit.txt", b"a\nb\nc\n");
    bench.put("gone.txt", b"x\n");
    bench.put("image.bin", b"\x89PNG\0\0data");
    let from = bench.capture();
    bench.put("edit.txt", b"a\nB\nc\nd\n");
    bench.put("new.txt", b"fresh\n");
    bench.put("image.bin", b"\x89PNG\0\0other");
    fs::remove_file(bench.root.join("gone.txt")).unwrap_or_else(|error| panic!("{error}"));
    let to = bench.capture();
    let entries = bench.workspace.compare(&from, &to);
    assert_eq!(entries.len(), 4);
    let edited = entry(&entries, "edit.txt");
    assert_eq!(edited["status"], "modified");
    assert_eq!(edited["before"], "a\nb\nc\n");
    assert_eq!(edited["after"], "a\nB\nc\nd\n");
    assert_eq!(edited["additions"], 2);
    assert_eq!(edited["deletions"], 1);
    assert_eq!(entry(&entries, "new.txt")["status"], "added");
    assert_eq!(entry(&entries, "new.txt")["additions"], 1);
    assert_eq!(entry(&entries, "gone.txt")["status"], "deleted");
    assert_eq!(entry(&entries, "gone.txt")["deletions"], 1);
    let binary = entry(&entries, "image.bin");
    assert_eq!(binary["before"], "");
    assert_eq!(binary["additions"], 0);
}

#[test]
fn compare_refuses_values_that_are_not_object_names() {
    let bench = Bench::new("compare-refuse");
    bench.put("a.txt", b"a\n");
    let tree = bench.capture();
    assert!(bench.workspace.compare("--help", &tree).is_empty());
}

#[test]
fn materialise_writes_snapshot_files_and_keeps_newer_ones() {
    let bench = Bench::new("materialise");
    bench.put("a.txt", b"first\n");
    let tree = bench.capture();
    bench.put("a.txt", b"second\n");
    bench.put("later.txt", b"added later\n");
    bench.workspace.materialise(&tree);
    assert_eq!(bench.text("a.txt").as_deref(), Some("first\n"));
    assert_eq!(bench.text("later.txt").as_deref(), Some("added later\n"));
}

#[test]
fn a_subfolder_scope_only_reports_changes_inside_it() {
    let bench = Bench::scoped("scope", "pkg");
    bench.put("pkg/in.txt", b"1\n");
    bench.put("other/out.txt", b"1\n");
    let tree = bench.capture();
    bench.put("pkg/in.txt", b"2\n");
    bench.put("other/out.txt", b"2\n");
    assert_eq!(
        bench.workspace.changed_since(&tree),
        vec![bench.absolute("pkg/in.txt")]
    );
}

#[test]
fn scope_pathspec_falls_back_to_the_whole_tree_outside_the_worktree() {
    let root = Path::new("/work/repo");
    assert_eq!(scope_pathspec(root, "/work/repo"), WHOLE_TREE);
    assert_eq!(scope_pathspec(root, "/work/repo/packages/a"), "packages/a");
    assert_eq!(scope_pathspec(root, "/elsewhere"), WHOLE_TREE);
}

#[test]
fn raw_and_batch_parsers_read_git_plumbing_output() {
    let zero = "0".repeat(40);
    let blob = "a".repeat(40);
    let raw = format!(
        ":000000 100644 {zero} {blob} A\0new file.txt\0:160000 160000 {blob} {blob} M\0sub\0"
    );
    let entries = tree_diff::parse_raw(raw.as_bytes());
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].path, "new file.txt");
    assert_eq!(entries[0].change, tree_diff::Change::Added);
    let batch = format!("{blob} blob 3\nabc\n{zero} missing\n");
    let blobs = tree_diff::parse_batch(batch.as_bytes());
    assert_eq!(blobs.get(&blob).map(Vec::as_slice), Some(&b"abc"[..]));
    assert_eq!(blobs.len(), 1);
}

#[test]
fn stores_created_by_earlier_engine_builds_keep_working() {
    let bench = Bench::new("legacy-store");
    assert!(bench.workspace.store.ready());
    assert!(
        bench
            .workspace
            .store
            .run(&["config", "core.bare", "false"])
            .is_ok()
    );
    bench.put("a.txt", b"kept\n");
    let tree = bench.capture();
    bench.put("a.txt", b"edited\n");
    bench.workspace.materialise(&tree);
    assert_eq!(bench.text("a.txt").as_deref(), Some("kept\n"));
}

#[test]
fn each_store_namespace_keeps_its_own_repository_per_project() {
    let root = Path::new("tree-capture").join("identity-a");
    assert_eq!(
        store_location(&root, PROJECT),
        root.join(format!("{PROJECT}.git"))
    );
    assert_ne!(
        store_location(&Path::new("tree-capture").join("identity-b"), PROJECT),
        store_location(&root, PROJECT)
    );
}

#[test]
fn pruning_keeps_referenced_snapshots_and_drops_the_rest() {
    let (bench, capture_root) = Bench::in_namespace("prune");
    bench.put("a.txt", b"first\n");
    let kept = bench.capture();
    bench.put("a.txt", b"second\n");
    let dropped = bench.capture();
    bench.put("a.txt", b"staged\n");
    let staged = bench.capture();
    prune_with(
        &capture_root,
        PROJECT,
        std::slice::from_ref(&kept),
        false,
        "--expire=now",
    );
    assert!(bench.workspace.holds_tree(&kept));
    assert!(!bench.workspace.holds_tree(&dropped));
    assert!(bench.workspace.holds_tree(&staged));
    bench.put("a.txt", b"third\n");
    bench.workspace.materialise(&kept);
    assert_eq!(bench.text("a.txt").as_deref(), Some("first\n"));
}

#[test]
fn a_second_prune_keeps_a_tree_it_kept_before_and_drops_the_rest() {
    let (bench, capture_root) = Bench::in_namespace("prune-again");
    bench.put(
        "a.txt", b"kept
",
    );
    let kept = bench.capture();
    bench.put(
        "a.txt", b"later
",
    );
    let later = bench.capture();
    let both = [kept.clone(), later.clone()];
    prune_with(&capture_root, PROJECT, &both, false, "--expire=now");
    assert!(bench.workspace.holds_tree(&kept));
    assert!(bench.workspace.holds_tree(&later));

    bench.put(
        "a.txt", b"unkept
",
    );
    let unkept = bench.capture();
    bench.put(
        "a.txt", b"staged
",
    );
    let staged = bench.capture();
    prune_with(
        &capture_root,
        PROJECT,
        std::slice::from_ref(&kept),
        false,
        "--expire=now",
    );
    assert!(
        bench.workspace.holds_tree(&kept),
        "a tree kept by both prunes survives"
    );
    assert!(
        !bench.workspace.holds_tree(&unkept),
        "an unkept tree is removed"
    );
    assert!(
        !bench.workspace.holds_tree(&later),
        "a tree no longer kept is removed"
    );
    assert!(bench.workspace.holds_tree(&staged));

    let refs = bench
        .workspace
        .store
        .run(&["for-each-ref", "--format=%(refname)", KEEP_REFS])
        .map(|raw| String::from_utf8_lossy(&raw).into_owned())
        .unwrap_or_default();
    assert_eq!(
        refs.lines().collect::<Vec<_>>(),
        vec![format!("{KEEP_REFS}{kept}")]
    );
}

#[test]
fn recent_snapshots_survive_the_grace_period_even_without_a_reference() {
    let (bench, capture_root) = Bench::in_namespace("prune-grace");
    bench.put("a.txt", b"in flight\n");
    let in_flight = bench.capture();
    prune(&capture_root, PROJECT, &[], false);
    assert!(bench.workspace.holds_tree(&in_flight));
}

#[test]
fn an_empty_workspace_removes_its_repository() {
    let (bench, capture_root) = Bench::in_namespace("prune-empty");
    bench.put("a.txt", b"x\n");
    bench.capture();
    let location = store_location(&capture_root, PROJECT);
    assert!(location.join("HEAD").is_file());
    prune(&capture_root, PROJECT, &[], true);
    assert!(!location.exists());
}

const CAPTURE_ROLE: &str = "ELLMGATE_TREE_CAPTURE_TEST_STORE";
const CAPTURE_WORK: &str = "ELLMGATE_TREE_CAPTURE_TEST_WORK";

#[test]
fn child_capture_worker() {
    let (Ok(store), Ok(work)) = (std::env::var(CAPTURE_ROLE), std::env::var(CAPTURE_WORK)) else {
        return;
    };
    let workspace = Workspace::at(PathBuf::from(store), PathBuf::from(work), WHOLE_TREE);
    for _ in 0..15 {
        let tree = workspace
            .capture()
            .unwrap_or_else(|| panic!("capture failed"));
        assert!(workspace.holds_tree(&tree));
    }
}

#[test]
fn two_engine_processes_capturing_one_project_share_the_store_safely() {
    let (bench, capture_root) = Bench::in_namespace("two-processes");
    for index in 0..20 {
        bench.put(&format!("file-{index}.txt"), b"content");
    }
    let store = store_location(&capture_root, PROJECT);
    let children: Vec<std::process::Child> = (0..2)
        .map(|_| {
            std::process::Command::new(ellmgate_process_self::image_path().unwrap())
                .args([
                    "--exact",
                    "tree_capture::tests::child_capture_worker",
                    "--test-threads=1",
                ])
                .env(CAPTURE_ROLE, &store)
                .env(CAPTURE_WORK, &bench.root)
                .spawn()
                .unwrap()
        })
        .collect();
    let tree = bench.capture();
    for child in children {
        assert!(child.wait_with_output().unwrap().status.success());
    }
    assert!(bench.workspace.holds_tree(&tree));
    assert_eq!(bench.capture(), tree);
}
