use std::fs;
use std::path::{Path, PathBuf};

use ellmgate_safe_remove::ScratchDir;

use super::super::{
    capture, is_standalone, materialise_into, scratch_changes, scratch_changes_within,
};
use super::*;

struct Bench {
    scratch: ScratchDir,
    workspace: PathBuf,
}

impl Bench {
    fn new(label: &str) -> Self {
        let scratch = ScratchDir::new(&format!("ellmgate-scratch-{label}"))
            .unwrap_or_else(|error| panic!("{error}"));
        let workspace = dunce::simplified(&scratch.path().join("work")).to_path_buf();
        fs::create_dir_all(&workspace).unwrap_or_else(|error| panic!("{error}"));
        Self { scratch, workspace }
    }

    fn put(&self, relative: &str, content: &[u8]) {
        write(&self.workspace, relative, content);
    }

    fn root(&self) -> PathBuf {
        self.scratch.path().join("tree-capture")
    }

    fn work(&self) -> String {
        self.workspace.to_string_lossy().into_owned()
    }

    fn copy(&self, name: &str) -> (PathBuf, Materialised) {
        let tree = capture(&self.root(), &self.work(), &self.work())
            .unwrap_or_else(|| panic!("the workspace is captured"));
        let destination = self.scratch.path().join("copies").join(name);
        let base = materialise_into(
            &self.root(),
            &self.work(),
            &self.work(),
            &tree,
            &destination,
        )
        .unwrap_or_else(|error| panic!("{error:?}"));
        (destination, base)
    }
}

fn write(root: &Path, relative: &str, content: &[u8]) {
    let path = root.join(relative);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap_or_else(|error| panic!("{error}"));
    }
    fs::write(path, content).unwrap_or_else(|error| panic!("{error}"));
}

#[test]
fn a_scratch_copy_holds_the_captured_files_in_its_own_repository() {
    let bench = Bench::new("copy");
    bench.put("src/lib.rs", b"pub fn one() {}\n");
    bench.put(".env", b"TOKEN=secret-value\n");
    fs::create_dir_all(bench.workspace.join(".git")).unwrap_or_else(|error| panic!("{error}"));
    let (copy, base) = bench.copy("one");
    assert_eq!(
        fs::read_to_string(copy.join("src/lib.rs")).ok().as_deref(),
        Some("pub fn one() {}\n")
    );
    assert!(!copy.join(".env").exists());
    assert_eq!(base.tree.len(), 40);
    assert!(is_standalone(&copy));
    let config = fs::read_to_string(copy.join(".git/config")).unwrap_or_default();
    assert!(!config.contains("[remote"));
    assert!(!config.contains("worktree"));
    assert!(copy.join(".git/HEAD").is_file());
}

#[test]
fn changes_in_the_copy_are_reported_against_its_base() {
    let bench = Bench::new("changes");
    bench.put("a.txt", b"one\n");
    bench.put("gone.txt", b"bye\n");
    let (copy, base) = bench.copy("changes");
    write(&copy, "a.txt", b"two\n");
    write(&copy, "new.txt", b"fresh\n");
    write(&copy, "image.bin", &[0, 159, 146, 150]);
    fs::remove_file(copy.join("gone.txt")).unwrap_or_else(|error| panic!("{error}"));
    let mut changes = scratch_changes(&copy, &base).unwrap_or_else(|error| panic!("{error:?}"));
    changes.sort_by(|left, right| left.path.cmp(&right.path));
    let summary: Vec<(&str, Option<&str>, Option<&str>, bool)> = changes
        .iter()
        .map(|change| {
            (
                change.path.as_str(),
                change.before.as_deref(),
                change.after.as_deref(),
                change.appliable(),
            )
        })
        .collect();
    assert_eq!(
        summary,
        vec![
            ("a.txt", Some("one\n"), Some("two\n"), true),
            ("gone.txt", Some("bye\n"), None, true),
            ("image.bin", None, None, false),
            ("new.txt", None, Some("fresh\n"), true),
        ]
    );
    assert!(fs::read_to_string(bench.workspace.join("a.txt")).is_ok_and(|text| text == "one\n"));
}

#[test]
fn a_file_over_one_mebibyte_is_listed_not_appliable() {
    let bench = Bench::new("large");
    bench.put("small.txt", b"x\n");
    let (copy, base) = bench.copy("large");
    let large = vec![b'a'; usize::try_from(MAX_APPLIED_FILE_BYTES).unwrap_or(0) + 1];
    write(&copy, "large.txt", &large);
    let changes = scratch_changes(&copy, &base).unwrap_or_else(|error| panic!("{error:?}"));
    assert_eq!(changes.len(), 1);
    assert!(changes[0].oversized);
    assert!(!changes[0].appliable());
}

#[test]
fn a_copy_into_a_folder_that_is_not_empty_is_refused() {
    let bench = Bench::new("occupied");
    bench.put("a.txt", b"one\n");
    let tree = capture(&bench.root(), &bench.work(), &bench.work())
        .unwrap_or_else(|| panic!("the workspace is captured"));
    let destination = bench.scratch.path().join("occupied");
    write(&destination, "left.txt", b"x");
    assert!(matches!(
        materialise_into(
            &bench.root(),
            &bench.work(),
            &bench.work(),
            &tree,
            &destination
        ),
        Err(ScratchRefusal::Failed(_))
    ));
}

#[test]
fn the_limits_refuse_a_tree_past_two_gibibytes_or_two_hundred_thousand_files() {
    assert_eq!(
        refusal_for(Extent {
            files: 10,
            bytes: 10
        }),
        None
    );
    assert_eq!(
        refusal_for(Extent {
            files: MAX_SCRATCH_FILES + 1,
            bytes: 1
        }),
        Some(ScratchRefusal::TooManyFiles)
    );
    assert_eq!(
        refusal_for(Extent {
            files: 1,
            bytes: MAX_SCRATCH_BYTES + 1
        }),
        Some(ScratchRefusal::TooLarge)
    );
    let listing = b"100644 blob 3b18e512dba79e4c8300dd08aeb37f8e728b8dad      12\ta b.txt\x00100644 blob 3b18e512dba79e4c8300dd08aeb37f8e728b8dad       5\tc.txt\x00";
    assert_eq!(
        extent_of(listing),
        Extent {
            files: 2,
            bytes: 17
        }
    );
}

#[test]
fn an_empty_workspace_copies_to_an_empty_repository() {
    let bench = Bench::new("empty");
    let (copy, base) = bench.copy("empty");
    assert!(is_standalone(&copy));
    write(&copy, "made.txt", b"new\n");
    let changes = scratch_changes(&copy, &base).unwrap_or_else(|error| panic!("{error:?}"));
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].after.as_deref(), Some("new\n"));
}

fn raw_entry(old_mode: &str, new_mode: &str, path: &str) -> Vec<u8> {
    let blob = "3b18e512dba79e4c8300dd08aeb37f8e728b8dad";
    let absent = "0000000000000000000000000000000000000000";
    let before = if old_mode == "000000" { absent } else { blob };
    format!(":{old_mode} {new_mode} {before} {blob} M\0{path}\0").into_bytes()
}

#[test]
fn a_link_or_submodule_entry_is_special() {
    let entries = super::super::tree_diff::parse_raw(&raw_entry("000000", "120000", "link"));
    assert!(entries.iter().all(|entry| entry.special));
    let entries = super::super::tree_diff::parse_raw(&raw_entry("100644", "160000", "module"));
    assert!(entries.iter().all(|entry| entry.special));
    let entries = super::super::tree_diff::parse_raw(&raw_entry("100644", "100644", "file.txt"));
    assert!(entries.iter().all(|entry| !entry.special));
}

#[test]
fn paths_that_could_leave_the_workspace_are_unsafe() {
    for path in [
        "a\n*** Add File: /etc/x",
        "carriage\rreturn",
        "nul\0byte",
        "bell\u{7}",
        "/etc/passwd",
        r"\\server\share",
        "C:/Windows/x",
        "c:relative",
        "../outside",
        "src/../../outside",
        ".git/hooks/pre-commit",
        "nested/.GIT/config",
        r"back\slash",
        "",
    ] {
        assert!(!safe_relative(path), "{path:?}");
    }
    for path in [
        "src/lib.rs",
        "docs/a b.md",
        ".github/workflows/ci.yml",
        "a..b/c.txt",
    ] {
        assert!(safe_relative(path), "{path:?}");
    }
}

#[test]
fn a_config_written_into_the_copy_is_reset_before_the_engine_adds() {
    let bench = Bench::new("filter");
    bench.put("a.txt", b"one\n");
    let (copy, base) = bench.copy("filter");
    let marker = bench.scratch.path().join("filter-ran");
    let marker_text = marker.to_string_lossy().replace('\\', "/");
    let hostile = format!(
        "[filter \"evil\"]\n\tclean = sh -c 'touch \"{marker_text}\"; cat'\n\trequired = true\n"
    );
    let config = copy.join(".git/config");
    let mut text = fs::read_to_string(&config).unwrap_or_default();
    text.push_str(&hostile);
    fs::write(&config, text).unwrap_or_else(|error| panic!("{error}"));
    write(&copy, ".gitattributes", b"* filter=evil\n");
    write(&copy, "a.txt", b"two\n");
    let _ = scratch_changes(&copy, &base);
    assert!(!marker.exists(), "the copy's own filter never runs");
    let after = fs::read_to_string(&config).unwrap_or_default();
    assert!(!after.contains("evil"));
}

#[test]
fn secret_and_credential_files_never_reach_a_copy() {
    let bench = Bench::new("secrets");
    bench.put("src/lib.rs", b"code\n");
    for secret in [
        "id_ecdsa",
        "id_dsa.pub",
        "deploy.ppk",
        "release.jks",
        "app.keystore",
        ".npmrc",
        ".pypirc",
        ".netrc",
        ".git-credentials",
        ".docker/config.json",
        "infra/terraform.tfstate",
        "infra/terraform.tfstate.backup",
        "certs/client.p12",
    ] {
        bench.put(secret, b"secret\n");
    }
    let (copy, _) = bench.copy("secrets");
    assert!(copy.join("src/lib.rs").exists());
    for secret in [
        "id_ecdsa",
        "id_dsa.pub",
        "deploy.ppk",
        "release.jks",
        "app.keystore",
        ".npmrc",
        ".pypirc",
        ".netrc",
        ".git-credentials",
        ".docker/config.json",
        "infra/terraform.tfstate",
        "infra/terraform.tfstate.backup",
        "certs/client.p12",
    ] {
        assert!(!copy.join(secret).exists(), "{secret}");
    }
}

#[test]
fn a_workspace_holding_a_credential_folder_is_not_copied() {
    for folder in [".aws/credentials", ".ssh/id_rsa", "deploy/.kube/config"] {
        let bench = Bench::new("credentials");
        bench.put("src/lib.rs", b"code\n");
        bench.put(folder, b"secret\n");
        let tree = capture(&bench.root(), &bench.work(), &bench.work())
            .unwrap_or_else(|| panic!("the workspace is captured"));
        let destination = bench.scratch.path().join("copies").join("refused");
        let refused = materialise_into(
            &bench.root(),
            &bench.work(),
            &bench.work(),
            &tree,
            &destination,
        );
        assert_eq!(refused, Err(ScratchRefusal::CredentialFolder), "{folder}");
    }
}

#[test]
fn a_copy_that_grows_past_its_cap_is_unusable() {
    let bench = Bench::new("growth");
    bench.put("a.txt", b"one\n");
    let (copy, base) = bench.copy("growth");
    for index in 0..5 {
        write(&copy, &format!("new-{index}.txt"), b"x\n");
    }
    let tight = Growth {
        files: 2,
        bytes: 1024,
    };
    assert_eq!(
        scratch_changes_within(&copy, &base, tight),
        Err(ScratchRefusal::TooLarge)
    );
    write(&copy, "big.bin", &vec![b'a'; 4096]);
    let roomy_files = Growth {
        files: 100,
        bytes: 1024,
    };
    assert_eq!(
        scratch_changes_within(&copy, &base, roomy_files),
        Err(ScratchRefusal::TooLarge)
    );
    assert!(scratch_changes(&copy, &base).is_ok());
}
