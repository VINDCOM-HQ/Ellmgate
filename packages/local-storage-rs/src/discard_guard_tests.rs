use std::path::PathBuf;
use std::process::Command;

use ellmgate_safe_remove::ScratchDir;

use super::{Binding, SecureStore};

const CHILD_ENV: &str = "ELLMGATE_LOCAL_STORAGE_DISCARD_GUARD_CHILD";
const CHILD_TEST: &str =
    "discard_guard_tests::child_discards_a_store_rooted_at_its_working_directory";
const VICTIM: &str = "victim.txt";

#[test]
#[ignore = "runs only as the child of a_store_rooted_at_the_working_directory_is_never_discarded"]
fn child_discards_a_store_rooted_at_its_working_directory() {
    if std::env::var_os(CHILD_ENV).is_none() {
        return;
    }
    let working = std::env::current_dir().expect("working dir");
    let store = SecureStore::open_with_key(
        working.clone(),
        Binding::local(String::from("test-user")).expect("binding"),
        [9; 32],
    )
    .expect("store at the working directory");
    store
        .write_bytes(&["session", "one"], b"secret")
        .expect("write");
    let refusal = store.clone().discard().expect_err("discard must refuse");
    assert!(
        format!("{refusal:#}").contains("refusing to remove"),
        "{refusal:#}"
    );
    assert!(working.join(VICTIM).exists());
    assert_eq!(
        store.read_bytes(&["session", "one"]).expect("read"),
        Some(b"secret".to_vec())
    );
}

#[test]
fn a_store_rooted_at_the_working_directory_is_never_discarded() {
    let victim = ScratchDir::new("ls-discard-cwd").expect("victim");
    let planted = victim.path().join(VICTIM);
    std::fs::write(&planted, b"must survive").expect("plant");
    let output = Command::new(ellmgate_process_self::image_path().expect("test binary"))
        .args([CHILD_TEST, "--exact", "--ignored", "--test-threads=1"])
        .env(CHILD_ENV, "1")
        .current_dir(victim.path())
        .output()
        .expect("child test runs");
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(
        output.status.success(),
        "{stdout}{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(stdout.contains("1 passed"), "{stdout}");
    assert!(planted.exists());
}

#[test]
fn a_store_in_its_own_directory_is_still_discarded() {
    let holder = ScratchDir::new("ls-discard-owned").expect("holder");
    let root: PathBuf = holder.path().join("store");
    let store = SecureStore::open_with_key(
        root.clone(),
        Binding::local(String::from("test-user")).expect("binding"),
        [9; 32],
    )
    .expect("store");
    store
        .write_bytes(&["session", "one"], b"secret")
        .expect("write");
    store.discard().expect("discard");
    assert!(!root.exists());
    assert!(holder.path().exists());
}
