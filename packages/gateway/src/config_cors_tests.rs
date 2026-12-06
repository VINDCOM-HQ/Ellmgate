use super::*;

const LOCAL_DEV: &str =
    "http://localhost:4455, http://127.0.0.1:4455, http://localhost:4600, http://127.0.0.1:4600";

#[test]
fn the_local_development_origins_load_in_debug_and_release_builds() {
    let expected = vec![
        "http://localhost:4455".to_string(),
        "http://127.0.0.1:4455".to_string(),
        "http://localhost:4600".to_string(),
        "http://127.0.0.1:4600".to_string(),
    ];
    for release in [false, true] {
        assert_eq!(
            parse_cors_allowed_origins(Some(LOCAL_DEV), release).ok(),
            Some(expected.clone())
        );
    }
}

#[test]
fn unset_or_blank_configures_no_origins() {
    for raw in [None, Some(""), Some(" , ,")] {
        assert_eq!(parse_cors_allowed_origins(raw, true).ok(), Some(Vec::new()));
    }
}

#[test]
fn https_origins_are_accepted_and_normalised() {
    assert_eq!(
        parse_cors_allowed_origins(
            Some("https://WebUI.Corp.Example, https://webui.corp.example:443/, https://chat.corp.example:8443"),
            true
        )
        .ok(),
        Some(vec![
            "https://webui.corp.example".to_string(),
            "https://chat.corp.example:8443".to_string(),
        ])
    );
}

#[test]
fn a_wildcard_or_opaque_origin_is_a_startup_error() {
    for raw in ["*", "https://webui.corp.example,*", "null", "NULL"] {
        for release in [false, true] {
            let message = parse_cors_allowed_origins(Some(raw), release)
                .expect_err("wildcard and opaque origins must be refused")
                .to_string();
            assert!(message.contains(CORS_ALLOWED_ORIGINS_ENV), "{message}");
        }
    }
}

#[test]
fn anything_beyond_scheme_host_and_port_is_refused() {
    for raw in [
        "https://webui.corp.example/app",
        "https://webui.corp.example/?x=1",
        "https://webui.corp.example/#frag",
        "https://user@webui.corp.example",
        "https://user:pw@webui.corp.example",
        "webui.corp.example",
        "ftp://webui.corp.example",
        "file:///etc/passwd",
        "https://",
        "not a url",
    ] {
        assert!(
            parse_cors_allowed_origins(Some(raw), false).is_err(),
            "{raw} must be refused"
        );
    }
}

#[test]
fn release_builds_refuse_plaintext_origins_except_loopback() {
    for raw in [
        "http://webui.corp.example",
        "http://10.0.0.5:4455",
        "http://webui:4455",
    ] {
        let message = parse_cors_allowed_origins(Some(raw), true)
            .expect_err("release builds need https")
            .to_string();
        assert!(message.contains("https://"), "{message}");
        assert!(parse_cors_allowed_origins(Some(raw), false).is_ok());
    }
    for raw in [
        "http://localhost:4455",
        "http://127.0.0.1:4455",
        "http://[::1]:4455",
    ] {
        assert!(parse_cors_allowed_origins(Some(raw), true).is_ok(), "{raw}");
    }
}
