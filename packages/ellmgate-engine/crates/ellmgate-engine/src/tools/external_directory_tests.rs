use super::*;
use serde_json::json;

fn project(label: &str) -> (std::path::PathBuf, ToolContext) {
    let root = std::env::temp_dir().join(format!(
        "ellmgate-external-directory-{label}-{}",
        std::process::id()
    ));
    std::fs::create_dir_all(root.join("src")).unwrap();
    let root = dunce::canonicalize(root).unwrap();
    let dir = root.to_string_lossy().into_owned();
    (
        root,
        ToolContext {
            session_id: String::new(),
            message_id: String::new(),
            worktree: dir.clone(),
            cwd: dir.clone(),
            directory: dir,
        },
    )
}

fn request(
    tool: &str,
    args: Value,
    ctx: &ToolContext,
) -> Option<(String, Vec<String>, Vec<String>)> {
    external_directory_request(tool, &args, ctx).unwrap()
}

fn forward(path: &std::path::Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

#[test]
fn a_search_path_inside_the_project_needs_no_external_directory_permission() {
    let (_root, ctx) = project("inside");
    for tool in ["grep", "glob", "list"] {
        assert_eq!(
            request(tool, json!({ "pattern": "x", "path": "src" }), &ctx),
            None,
            "{tool}"
        );
        assert_eq!(
            request(tool, json!({ "pattern": "x" }), &ctx),
            None,
            "{tool}"
        );
    }
}

#[test]
fn a_search_path_outside_the_project_asks_with_the_canonical_target() {
    let (root, ctx) = project("outside");
    let parent = root.parent().unwrap();
    for tool in ["grep", "glob", "list"] {
        let (permission, patterns, always) = request(
            tool,
            json!({ "pattern": "x", "path": forward(parent) }),
            &ctx,
        )
        .unwrap_or_default();
        assert_eq!(permission, "external_directory", "{tool}");
        assert_eq!(patterns, vec![format!("{}/*", forward(parent))]);
        assert_eq!(always, patterns);
    }
}

#[test]
fn a_dot_dot_path_is_resolved_before_the_prompt_so_the_real_target_is_shown() {
    let (root, ctx) = project("dotdot");
    let sneaky = format!("{}/src/../../", forward(&root));
    let (_, patterns, _) =
        request("grep", json!({ "pattern": "x", "path": sneaky }), &ctx).unwrap_or_default();
    assert_eq!(
        patterns,
        vec![format!("{}/*", forward(root.parent().unwrap()))]
    );
    assert!(!patterns[0].contains(".."), "{patterns:?}");
}

#[test]
fn a_dot_dot_path_to_a_location_that_does_not_exist_is_refused_outright() {
    let (root, ctx) = project("dotdot-missing");
    let missing = format!("{}/no-such/../../../x/y", forward(&root));
    assert!(external_directory_request("list", &json!({ "path": missing }), &ctx).is_err());
}

#[test]
fn read_write_and_edit_outside_the_project_ask_for_external_directory() {
    let (root, ctx) = project("files");
    let outside_file = root.parent().unwrap().join("ellmgate-elsewhere.txt");
    for tool in ["read", "write", "edit"] {
        let (permission, patterns, _) =
            request(tool, json!({ "filePath": forward(&outside_file) }), &ctx).unwrap_or_default();
        assert_eq!(permission, "external_directory", "{tool}");
        assert_eq!(
            patterns,
            vec![format!("{}/*", forward(root.parent().unwrap()))]
        );
        assert_eq!(
            request(tool, json!({ "filePath": "src/new/file.rs" }), &ctx),
            None,
            "{tool}"
        );
    }
}

#[test]
fn a_bash_workdir_outside_the_project_asks_for_external_directory_permission() {
    let (root, ctx) = project("workdir");
    let outside = forward(root.parent().unwrap());
    assert_eq!(
        request("bash", json!({ "command": "ls", "workdir": outside }), &ctx)
            .map(|(permission, _, _)| permission)
            .as_deref(),
        Some("external_directory")
    );
    assert_eq!(
        request("bash", json!({ "command": "ls", "workdir": "src" }), &ctx),
        None
    );
}

#[cfg(windows)]
#[test]
fn a_junction_inside_the_project_that_points_outside_asks_with_the_real_target() {
    let (root, ctx) = project("junction");
    let outside = root
        .parent()
        .unwrap()
        .join(format!("ellmgate-junction-target-{}", std::process::id()));
    std::fs::create_dir_all(&outside).unwrap();
    let link = root.join("escape");
    let made = std::process::Command::new(
        crate::tools::trusted_program::shell_program("cmd.exe").unwrap(),
    )
    .args(["/D", "/C", "mklink", "/J"])
    .arg(&link)
    .arg(&outside)
    .output()
    .unwrap();
    assert!(made.status.success());
    let (_, patterns, _) = request("list", json!({ "path": "escape" }), &ctx).unwrap_or_default();
    assert_eq!(
        patterns,
        vec![format!(
            "{}/*",
            forward(&dunce::canonicalize(&outside).unwrap())
        )]
    );
    let _ = std::fs::remove_dir(&link);
    let _ = std::fs::remove_dir_all(&outside);
}

#[cfg(unix)]
#[test]
fn a_symlink_inside_the_project_that_points_outside_asks_with_the_real_target() {
    let (root, ctx) = project("symlink");
    let outside = dunce::canonicalize(root.parent().unwrap()).unwrap();
    let link = root.join("escape");
    let _ = std::fs::remove_file(&link);
    std::os::unix::fs::symlink(&outside, &link).unwrap();
    let (_, patterns, _) = request("list", json!({ "path": "escape" }), &ctx).unwrap_or_default();
    assert_eq!(patterns, vec![format!("{}/*", forward(&outside))]);
}

#[test]
fn an_always_grant_for_one_directory_does_not_cover_a_dot_dot_escape_from_it() {
    let grant = vec![
        json!({ "permission": "external_directory", "action": "allow", "pattern": "/work/other-repo/*" }),
    ];
    assert_eq!(
        crate::permission::evaluate("external_directory", "/work/other-repo/src/*", &[&grant]),
        "allow"
    );
    assert_eq!(
        crate::permission::evaluate(
            "external_directory",
            "/work/other-repo/../.ssh/*",
            &[&grant]
        ),
        "ask"
    );
    assert_eq!(
        crate::permission::evaluate("external_directory", "/work/other-repo-evil/*", &[&grant]),
        "ask"
    );
}

#[test]
fn the_default_tool_output_rule_does_not_cover_a_dot_dot_escape() {
    let glob = crate::permission::truncate_glob();
    let rules = crate::permission::ensure_truncate_allowed(Vec::new());
    let inside = glob.replace('*', "result.txt");
    let escape = glob.replace('*', "../../.ssh/id_rsa");
    assert_eq!(
        crate::permission::evaluate("external_directory", &inside, &[&rules]),
        "allow"
    );
    assert_eq!(
        crate::permission::evaluate("external_directory", &escape, &[&rules]),
        "ask"
    );
}

#[test]
fn deny_rules_still_apply_to_a_dot_dot_path() {
    let deny = vec![json!({ "permission": "read", "action": "deny", "pattern": "*" })];
    assert_eq!(
        crate::permission::evaluate("read", "/a/../b", &[&deny]),
        "deny"
    );
}

fn check(tool: &str, args: Value, ctx: &ToolContext) -> super::external_directory::ExternalCheck {
    super::external_directory::external_directory_check(tool, &args, ctx).unwrap()
}

#[test]
fn an_apply_patch_move_to_outside_the_project_asks_for_external_directory() {
    let (root, ctx) = project("patch-move");
    std::fs::write(root.join("inside.txt"), "a\n").unwrap();
    let patch = "*** Begin Patch\n*** Update File: inside.txt\n*** Move to: ../outside/patch_move.txt\n@@\n-a\n+b\n*** End Patch";
    let checked = check("apply_patch", json!({ "patchText": patch }), &ctx);
    let (permission, patterns, always) = checked.request.unwrap_or_default();
    assert_eq!(permission, "external_directory");
    assert_eq!(
        patterns,
        vec![format!("{}/outside/*", forward(root.parent().unwrap()))]
    );
    assert_eq!(always, patterns);
    let rewritten = checked
        .args
        .get("patchText")
        .and_then(Value::as_str)
        .unwrap_or_default();
    assert!(rewritten.contains(&format!(
        "*** Update File: {}",
        root.join("inside.txt").to_string_lossy()
    )));
    assert!(!rewritten.contains(".."), "{rewritten}");
}

#[test]
fn an_apply_patch_add_file_on_an_absolute_outside_path_asks_for_external_directory() {
    let (root, ctx) = project("patch-abs");
    let outside = root.parent().unwrap().join("patch_abs.txt");
    let patch = format!(
        "*** Begin Patch\n*** Add File: {}\n+x\n*** End Patch",
        outside.to_string_lossy()
    );
    let (permission, _, _) = check("apply_patch", json!({ "patchText": patch }), &ctx)
        .request
        .unwrap_or_default();
    assert_eq!(permission, "external_directory");
}

#[test]
fn apply_patch_edit_permission_covers_the_move_target_with_a_specific_always_pattern() {
    let (root, ctx) = project("patch-perm");
    std::fs::write(root.join("a.txt"), "a\n").unwrap();
    let patch = "*** Begin Patch\n*** Update File: a.txt\n*** Move to: moved/b.txt\n@@\n-a\n+b\n*** End Patch";
    let (permission, patterns, always) =
        super::permission_request("apply_patch", &json!({ "patchText": patch }), &ctx)
            .unwrap_or_default();
    assert_eq!(permission, "edit");
    assert_eq!(
        patterns,
        vec![String::from("a.txt"), String::from("moved/b.txt")]
    );
    assert_eq!(always, patterns);
    assert!(!always.contains(&String::from("*")));
}

#[test]
fn office_write_always_pattern_is_the_file_not_everything() {
    let (_root, ctx) = project("office-perm");
    let (_, patterns, always) = super::permission_request(
        "office_write",
        &json!({ "filePath": "doc.docx", "spec": { "format": "docx" } }),
        &ctx,
    )
    .unwrap_or_default();
    assert_eq!(patterns, vec![String::from("doc.docx")]);
    assert_eq!(always, patterns);
}

#[test]
fn office_write_merge_inputs_outside_the_project_ask_and_are_rewritten_to_canonical_paths() {
    let (root, ctx) = project("office-merge");
    let outside = root.parent().unwrap().join("secret.pdf");
    let args = json!({
        "filePath": "out.pdf",
        "spec": { "format": "pdf", "operations": [{ "type": "merge", "files": ["in.pdf", outside.to_string_lossy()] }] }
    });
    let checked = check("office_write", args, &ctx);
    assert_eq!(
        checked
            .request
            .map(|(permission, _, _)| permission)
            .as_deref(),
        Some("external_directory")
    );
    let files = checked
        .args
        .pointer("/spec/operations/0/files")
        .cloned()
        .unwrap_or_default();
    assert_eq!(files[0], json!(root.join("in.pdf").to_string_lossy()));
}

#[test]
fn a_write_through_a_dangling_link_inside_the_project_is_seen_as_outside() {
    let (root, ctx) = project("dangling");
    let outside = root
        .parent()
        .unwrap()
        .join(format!("ellmgate-dangling-target-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&outside);
    let link = root.join("innocent");
    let _ = std::fs::remove_dir(&link);
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, &link).unwrap();
    #[cfg(windows)]
    {
        let made = std::process::Command::new(
            crate::tools::trusted_program::shell_program("cmd.exe").unwrap(),
        )
        .args(["/D", "/C", "mklink", "/J"])
        .arg(&link)
        .arg(&outside)
        .output()
        .unwrap();
        assert!(made.status.success());
    }
    let checked = check("write", json!({ "filePath": "innocent/planted.txt" }), &ctx);
    let (permission, patterns, _) = checked.request.unwrap_or_default();
    assert_eq!(permission, "external_directory");
    assert_eq!(patterns, vec![format!("{}/*", forward(&outside))]);
    assert_eq!(
        checked.args.get("filePath").and_then(Value::as_str),
        Some(outside.join("planted.txt").to_string_lossy().as_ref())
    );
    let _ = std::fs::remove_dir(&link);
}

#[test]
fn a_new_deep_path_behind_a_junction_is_shown_with_its_real_location() {
    let (root, ctx) = project("deep-junction");
    let outside = root
        .parent()
        .unwrap()
        .join(format!("ellmgate-deep-target-{}", std::process::id()));
    std::fs::create_dir_all(&outside).unwrap();
    let link = root.join("jn");
    let _ = std::fs::remove_dir(&link);
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, &link).unwrap();
    #[cfg(windows)]
    {
        let made = std::process::Command::new(
            crate::tools::trusted_program::shell_program("cmd.exe").unwrap(),
        )
        .args(["/D", "/C", "mklink", "/J"])
        .arg(&link)
        .arg(&outside)
        .output()
        .unwrap();
        assert!(made.status.success());
    }
    let (_, patterns, _) = check("write", json!({ "filePath": "jn/a/b/c.txt" }), &ctx)
        .request
        .unwrap_or_default();
    assert_eq!(
        patterns,
        vec![format!(
            "{}/a/b/*",
            forward(&dunce::canonicalize(&outside).unwrap())
        )]
    );
    let _ = std::fs::remove_dir(&link);
    let _ = std::fs::remove_dir_all(&outside);
}

#[cfg(unix)]
#[test]
fn an_in_project_symlink_to_a_dotenv_file_is_checked_as_the_dotenv_file() {
    let (root, ctx) = project("dotenv-link");
    std::fs::write(root.join(".env"), "SECRET=1").unwrap();
    let _ = std::fs::remove_file(root.join("harmless.txt"));
    std::os::unix::fs::symlink(root.join(".env"), root.join("harmless.txt")).unwrap();
    let canonical = check("read", json!({ "filePath": "harmless.txt" }), &ctx).args;
    let (_, patterns, _) = super::permission_request("read", &canonical, &ctx).unwrap_or_default();
    assert!(patterns[0].ends_with("/.env"), "{patterns:?}");
}

#[test]
fn office_write_images_outside_the_project_ask_before_they_are_read() {
    let (root, ctx) = project("office-image");
    let outside = root.parent().unwrap().join("logo.png");
    let args = json!({
        "filePath": "out.docx",
        "spec": { "format": "docx", "content": [
            "Intro",
            { "type": "image", "path": outside.to_string_lossy(), "alt": "Logo" }
        ] }
    });
    let checked = check("office_write", args, &ctx);
    assert_eq!(
        checked
            .request
            .map(|(permission, _, _)| permission)
            .as_deref(),
        Some("external_directory")
    );

    let markdown = json!({
        "filePath": "out.docx",
        "spec": { "format": "docx", "content": [format!("![Logo]({})", outside.to_string_lossy().replace('\\', "/"))] }
    });
    let checked = check("office_write", markdown, &ctx);
    assert!(checked.request.is_some());

    let inside = json!({
        "filePath": "out.docx",
        "spec": { "format": "docx", "content": [{ "type": "image", "path": "logo.png", "alt": "Logo" }] }
    });
    assert!(check("office_write", inside, &ctx).request.is_none());
}
