use super::*;

#[test]
fn without_the_os_keystore_feature_the_default_source_refuses_and_creates_nothing() {
    let source = OsKeySource {
        helper: None,
        fallback: os_credential_store(),
    };
    for allow_create in [true, false] {
        let refused = source
            .load_or_create("an-account", allow_create)
            .err()
            .map(|error| format!("{error:#}"))
            .unwrap_or_default();
        assert!(refused.contains(NO_OS_KEYSTORE), "{refused}");
    }
    let forgotten = source
        .forget("an-account")
        .err()
        .map(|error| format!("{error:#}"))
        .unwrap_or_default();
    assert!(forgotten.contains(NO_OS_KEYSTORE), "{forgotten}");
}

#[cfg(not(target_os = "macos"))]
#[test]
fn without_the_os_keystore_feature_installer_values_fail_closed() {
    let read = crate::installer_keyvault::read_installer_value("ellmgate", "config-signing-key")
        .err()
        .map(|error| format!("{error:#}"))
        .unwrap_or_default();
    assert!(read.contains(NO_OS_KEYSTORE), "{read}");
}
