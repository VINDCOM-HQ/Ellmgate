use base64::Engine;
use serde_json::Value;

use super::*;

fn scratch(label: &str) -> PathBuf {
    let mut random = [0u8; 8];
    getrandom::getrandom(&mut random).expect("random");
    std::env::temp_dir().join(format!(
        "ellmgate-serve-credential-{label}-{}-{}",
        std::process::id(),
        hex::encode(random)
    ))
}

#[test]
fn a_generated_password_carries_256_bits() {
    let first = GeneratedCredential::generate().expect("generated");
    let second = GeneratedCredential::generate().expect("generated");
    let decoded = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(first.password())
        .expect("base64url");
    assert_eq!(decoded.len(), 32);
    assert_ne!(first.password(), second.password());
    assert_eq!(
        first.basic_credentials(),
        format!("ellmgate:{}", first.password())
    );
}

#[test]
fn publish_writes_the_url_username_and_password_and_replaces_older_files() {
    let dir = scratch("publish");
    let file = dir.join("state").join(FILE_NAME);
    let first = GeneratedCredential::generate().expect("generated");
    publish(&file, "http://127.0.0.1:4096", &first).expect("published");
    let second = GeneratedCredential::generate().expect("generated");
    publish(&file, "http://127.0.0.1:5000", &second).expect("republished");

    let stored: Value = serde_json::from_slice(&std::fs::read(&file).expect("file")).expect("json");
    assert_eq!(stored["url"], "http://127.0.0.1:5000");
    assert_eq!(stored["username"], "ellmgate");
    assert_eq!(stored["password"], second.password());
    let leftovers = std::fs::read_dir(file.parent().expect("parent"))
        .expect("listing")
        .count();
    assert_eq!(leftovers, 1, "no staging file may remain");

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&file)
            .expect("metadata")
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    retire(&file, &first);
    assert!(file.exists(), "another serve's credential is left alone");
    retire(&file, &second);
    assert!(!file.exists());
    let _ = std::fs::remove_dir_all(&dir);
}
