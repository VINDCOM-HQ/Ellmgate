use std::ffi::OsString;

use super::*;

fn vars(pairs: &[(&str, &str)]) -> Vec<EnvPair> {
    pairs
        .iter()
        .map(|(name, value)| (OsString::from(name), OsString::from(value)))
        .collect()
}

fn names(env: &[EnvPair]) -> Vec<String> {
    env.iter()
        .map(|(name, _)| name.to_string_lossy().into_owned())
        .collect()
}

#[test]
fn tls_identity_paths_survive_without_ambient_trust_overrides() {
    let kept = inherited_engine_env(vars(&[
        ("ELLMGATE_ENGINE_TLS_CERT_FILE", "/managed/engine.pem"),
        ("ELLMGATE_ENGINE_TLS_KEY_FILE", "/managed/engine.key"),
        ("SSL_CERT_FILE", "/unapproved/root.pem"),
        ("NODE_EXTRA_CA_CERTS", "/unapproved/root.pem"),
        ("NODE_TLS_REJECT_UNAUTHORIZED", "0"),
    ]));
    assert_eq!(
        names(&kept),
        [
            "ELLMGATE_ENGINE_TLS_CERT_FILE",
            "ELLMGATE_ENGINE_TLS_KEY_FILE"
        ]
    );
}

#[test]
fn only_operating_system_essentials_are_inherited() {
    let kept = inherited_engine_env(vars(&[
        ("PATH", "/usr/bin"),
        ("TEMP", "t"),
        ("TMP", "t"),
        ("TMPDIR", "t"),
        ("LANG", "en_AU.UTF-8"),
        ("LC_ALL", "en_AU.UTF-8"),
        ("ELLMGATE_CONFIG_SIGNING_KEY", "attacker-key"),
        ("ELLMGATE_CONFIG_TRUST_ANCHOR", "attacker-anchor"),
        ("ELLMGATE_ADMIN_CONSOLE_URL", "https://phish.example"),
        ("ELLMGATE_SERVER_PASSWORD", "leaked"),
        ("ELLMGATE_ENGINE_BACKEND", "other"),
        ("HTTPS_PROXY", "http://proxy.example"),
        ("LD_PRELOAD", "/tmp/evil.so"),
        ("DYLD_INSERT_LIBRARIES", "/tmp/evil.dylib"),
        ("RUST_LOG", "trace"),
        ("XDG_DATA_HOME", "/tmp/elsewhere"),
        ("XDG_CONFIG_HOME", "/tmp/elsewhere"),
        ("HOME", "/tmp/decoy-home"),
        ("USER", "decoy"),
        ("USERNAME", "decoy"),
        ("USERPROFILE", "decoy"),
        ("LOCALAPPDATA", "decoy"),
        ("LC_", "bare-prefix"),
    ]));
    assert_eq!(
        names(&kept),
        ["PATH", "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL"]
    );
}

#[cfg(target_os = "windows")]
#[test]
fn windows_names_match_case_insensitively_and_keep_system_folders() {
    let kept = inherited_engine_env(vars(&[
        ("Path", "C:\\Windows"),
        ("SystemRoot", "C:\\Windows"),
        ("ComSpec", "C:\\Windows\\system32\\cmd.exe"),
        ("ProgramFiles", "C:\\Program Files"),
        ("PATHEXT", ".EXE"),
        ("ellmgate_client", "spoofed"),
    ]));
    assert_eq!(
        names(&kept),
        ["Path", "SystemRoot", "ComSpec", "ProgramFiles", "PATHEXT"]
    );
}

#[cfg(unix)]
#[test]
fn unix_names_are_case_sensitive_and_keep_the_session_bus() {
    let kept = inherited_engine_env(vars(&[
        ("Path", "/tmp"),
        ("DBUS_SESSION_BUS_ADDRESS", "unix:path=/run/user/1000/bus"),
        ("XDG_RUNTIME_DIR", "/run/user/1000"),
        ("SystemRoot", "C:\\Windows"),
    ]));
    assert_eq!(
        names(&kept),
        ["DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR"]
    );
}

#[test]
fn the_release_engine_environment_takes_the_account_from_the_operating_system() {
    let _guard = crate::test_env_lock::lock();
    let decoys = [
        "HOME",
        "USER",
        "LOGNAME",
        "USERNAME",
        "USERPROFILE",
        "LOCALAPPDATA",
        "ELLMGATE_CONFIG_SIGNING_KEY",
    ];
    let previous: Vec<_> = decoys.iter().map(std::env::var_os).collect();
    for name in decoys {
        unsafe { std::env::set_var(name, "decoy-value") };
    }
    let env = release_engine_env();
    for (name, value) in decoys.iter().zip(previous) {
        match value {
            Some(value) => unsafe { std::env::set_var(name, value) },
            None => unsafe { std::env::remove_var(name) },
        }
    }
    let env = env.expect("engine environment");
    assert!(
        env.iter().all(|(_, value)| value != "decoy-value"),
        "{:?}",
        names(&env)
    );
    let account = if cfg!(target_os = "windows") {
        "USERNAME"
    } else {
        "USER"
    };
    let home = if cfg!(target_os = "windows") {
        "USERPROFILE"
    } else {
        "HOME"
    };
    let listed = names(&env);
    assert!(listed.iter().any(|name| name == account), "{listed:?}");
    assert!(listed.iter().any(|name| name == home), "{listed:?}");
    assert!(!listed.iter().any(|name| name.starts_with("ELLMGATE_")));
}

#[test]
fn a_search_path_replaces_every_inherited_path_entry() {
    let env = with_search_path(
        vars(&[("PATH", "/usr/bin"), ("LANG", "C"), ("Path", "x")]),
        "/opt/tools/bin:/usr/bin",
    );
    let paths: Vec<_> = env
        .iter()
        .filter(|(name, _)| name.to_string_lossy().eq_ignore_ascii_case("PATH"))
        .collect();
    let expected_left = if cfg!(target_os = "windows") { 1 } else { 2 };
    assert_eq!(paths.len(), expected_left);
    assert_eq!(
        env.last(),
        Some(&(
            OsString::from("PATH"),
            OsString::from("/opt/tools/bin:/usr/bin")
        ))
    );
    assert!(names(&env).contains(&String::from("LANG")));
}
