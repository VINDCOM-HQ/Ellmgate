use ellmgate_safe_remove::ScratchDir;

use super::*;

fn change(path: &str, before: Option<&str>, after: Option<&str>) -> ScratchChange {
    ScratchChange {
        path: path.to_string(),
        before: before.map(str::to_string),
        after: after.map(str::to_string),
        binary: false,
        oversized: false,
        special: false,
        unsafe_path: false,
    }
}

fn workspace(files: &[(&str, &str)]) -> ScratchDir {
    let dir =
        ScratchDir::new("ellmgate-improvement-apply").unwrap_or_else(|error| panic!("{error}"));
    for (path, text) in files {
        let target = dir.path().join(path);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).unwrap_or_else(|error| panic!("{error}"));
        }
        std::fs::write(target, text).unwrap_or_else(|error| panic!("{error}"));
    }
    dir
}

#[test]
fn an_unchanged_workspace_gets_one_patch_for_every_appliable_change() {
    let dir = workspace(&[("src/a.rs", "one\ntwo\n"), ("old.txt", "bye\n")]);
    let changes = vec![
        change("src/a.rs", Some("one\ntwo\n"), Some("one\n2\n")),
        change("new.txt", None, Some("fresh\nline\n")),
        change("old.txt", Some("bye\n"), None),
        ScratchChange {
            binary: true,
            ..change("logo.png", None, None)
        },
    ];
    let plan = plan(&changes, dir.path());
    assert!(plan.drifted.is_empty());
    assert_eq!(plan.skipped, vec!["logo.png"]);
    let patch = plan.patch.unwrap_or_default();
    assert_eq!(
        patch,
        [
            "*** Begin Patch",
            "*** Update File: src/a.rs",
            "@@",
            "-one",
            "-two",
            "+one",
            "+2",
            "*** Add File: new.txt",
            "+fresh",
            "+line",
            "*** Delete File: old.txt",
            "*** End Patch",
        ]
        .join("\n")
    );
    let parsed = crate::patch::parse_document(&patch).unwrap_or_default();
    assert_eq!(parsed.len(), 3);
}

#[test]
fn a_file_changed_since_the_capture_stops_the_whole_apply() {
    let dir = workspace(&[("src/a.rs", "edited by the person\n")]);
    let changes = vec![
        change("src/a.rs", Some("one\n"), Some("two\n")),
        change("new.txt", None, Some("x\n")),
    ];
    let plan = plan(&changes, dir.path());
    assert_eq!(plan.drifted, vec!["src/a.rs"]);
    assert_eq!(plan.patch, None);
}

#[test]
fn a_file_created_in_the_workspace_meanwhile_is_drift() {
    let dir = workspace(&[("new.txt", "made by hand\n")]);
    let plan = plan(&[change("new.txt", None, Some("x\n"))], dir.path());
    assert_eq!(plan.drifted, vec!["new.txt"]);
}

#[test]
fn the_shown_diff_names_each_changed_file() {
    let shown = shown_diff(&[change("a.txt", Some("one\n"), Some("two\n"))]);
    assert!(shown.contains("a.txt"));
    assert!(shown.contains("-one"));
    assert!(shown.contains("+two"));
}

#[test]
fn names_that_could_leave_the_workspace_are_listed_never_patched() {
    let dir = workspace(&[(
        "ok.txt", "one
",
    )]);
    let hostile = [
        "x
*** Add File: /tmp/ellmgate-escape",
        "/etc/ellmgate-escape",
        "../ellmgate-escape",
        ".git/hooks/pre-commit",
        "C:/ellmgate-escape",
    ];
    let mut changes: Vec<ScratchChange> = hostile
        .iter()
        .map(|path| {
            change(
                path,
                None,
                Some(
                    "x
",
                ),
            )
        })
        .collect();
    changes.push(change(
        "ok.txt",
        Some(
            "one
",
        ),
        Some(
            "two
",
        ),
    ));
    let plan = plan(&changes, dir.path());
    let patch = plan.patch.unwrap_or_default();
    assert!(patch.contains("*** Update File: ok.txt"));
    assert!(!patch.contains("ellmgate-escape"), "{patch}");
    assert!(!patch.contains(".git/hooks"), "{patch}");
    for path in hostile {
        assert!(
            plan.skipped.iter().any(|skipped| skipped == path),
            "{path:?}"
        );
    }
    assert!(plan.drifted.is_empty());
}

#[test]
fn a_link_or_flagged_change_is_listed_never_patched() {
    let dir = workspace(&[]);
    let changes = vec![
        ScratchChange {
            special: true,
            ..change("link", None, Some("/etc/passwd"))
        },
        ScratchChange {
            unsafe_path: true,
            ..change(
                "flagged",
                None,
                Some(
                    "x
",
                ),
            )
        },
    ];
    let plan = plan(&changes, dir.path());
    assert_eq!(plan.patch, None);
    assert_eq!(plan.skipped, vec!["link", "flagged"]);
}

#[test]
fn a_patch_that_parses_to_other_files_than_planned_is_refused() {
    let planned = change(
        "a.txt",
        None,
        Some(
            "x
",
        ),
    );
    let honest = patch_text(&[&planned]).unwrap_or_default();
    assert!(verified(&honest, &[&planned]));
    let smuggled = honest.replace(
        "*** End Patch",
        "*** Add File: /tmp/elsewhere
+x
*** End Patch",
    );
    assert!(!verified(&smuggled, &[&planned]));
    let deleting = honest.replace(
        "*** Add File: a.txt
+x",
        "*** Delete File: a.txt",
    );
    assert!(!verified(&deleting, &[&planned]));
}
