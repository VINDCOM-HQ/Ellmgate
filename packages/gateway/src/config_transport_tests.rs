use super::*;

fn console_transport_from(raw: &str, flags: TransportFlags) -> Result<ConsoleTransport> {
    console_transport_with_policy(raw, flags, true)
}

fn validate_external_url(raw: &str, allow_insecure_oidc: bool) -> Result<()> {
    external_url_with_policy(raw, allow_insecure_oidc, true)
}

const NONE: TransportFlags = TransportFlags {
    allow_insecure_oidc: false,
    allow_plaintext_console: false,
};
const PLAINTEXT: TransportFlags = TransportFlags {
    allow_insecure_oidc: false,
    allow_plaintext_console: true,
};
const INSECURE: TransportFlags = TransportFlags {
    allow_insecure_oidc: true,
    allow_plaintext_console: false,
};

#[test]
fn an_https_console_url_needs_no_flag() {
    for flags in [NONE, PLAINTEXT, INSECURE] {
        assert_eq!(
            console_transport_from("https://console.corp.example", flags).ok(),
            Some(ConsoleTransport::Tls)
        );
    }
    assert_eq!(ConsoleTransport::Tls.startup_warning(), None);
}

#[test]
fn a_plaintext_console_url_is_refused_without_a_flag() {
    let message = console_transport_from("http://admin-console:3000", NONE)
        .expect_err("http needs an explicit exception")
        .to_string();
    assert!(
        message.contains(ALLOW_PLAINTEXT_CONSOLE_URL_ENV),
        "{message}"
    );
    assert!(message.contains("https://"), "{message}");
}

#[test]
fn the_plaintext_flag_covers_internal_network_hosts() {
    for url in [
        "http://admin-console:3000",
        "http://localhost:5000",
        "http://127.0.0.1:9",
        "http://10.0.4.7:3000",
        "http://172.18.0.3:3000",
        "http://192.168.1.20:3000",
        "http://[::1]:3000",
        "http://[fd12:3456::7]:3000",
        "http://admin-console.ellmgate.svc:3000",
        "http://admin-console.ellmgate.svc.cluster.local:3000",
        "http://console.corp.internal:3000",
        "http://console.localhost:3000",
    ] {
        assert_eq!(
            console_transport_from(url, PLAINTEXT).ok(),
            Some(ConsoleTransport::PlaintextInternal),
            "{url}"
        );
    }
}

#[test]
fn the_plaintext_flag_never_covers_a_public_host() {
    for url in [
        "http://console.corp.example",
        "http://8.8.8.8:3000",
        "http://[2001:db8::1]:3000",
        "http://console.example.com.svc.evil.example",
    ] {
        let message = console_transport_from(url, PLAINTEXT)
            .expect_err("public hosts need https")
            .to_string();
        assert!(message.contains("internal network"), "{message}");
    }
}

#[test]
fn insecure_oidc_still_permits_a_plaintext_console_with_its_own_warning() {
    assert_eq!(
        console_transport_from("http://console.corp.example", INSECURE).ok(),
        Some(ConsoleTransport::PlaintextInsecureOidc)
    );
    assert_eq!(
        console_transport_from("http://admin-console:3000", INSECURE).ok(),
        Some(ConsoleTransport::PlaintextInsecureOidc)
    );
    let both = TransportFlags {
        allow_insecure_oidc: true,
        allow_plaintext_console: true,
    };
    assert_eq!(
        console_transport_from("http://admin-console:3000", both).ok(),
        Some(ConsoleTransport::PlaintextInternal)
    );
}

#[test]
fn every_plaintext_transport_logs_a_startup_warning() {
    let internal = ConsoleTransport::PlaintextInternal
        .startup_warning()
        .unwrap_or_default();
    assert!(internal.contains(ALLOW_PLAINTEXT_CONSOLE_URL_ENV));
    assert!(internal.contains("TLS or mTLS"));
    let insecure = ConsoleTransport::PlaintextInsecureOidc
        .startup_warning()
        .unwrap_or_default();
    assert!(insecure.contains(ALLOW_INSECURE_OIDC_ENV));
}

#[test]
fn other_schemes_and_garbage_are_refused() {
    for url in ["ftp://admin-console", "admin-console:3000", "not a url"] {
        assert!(console_transport_from(url, PLAINTEXT).is_err(), "{url}");
    }
}

#[test]
fn identity_provider_urls_need_https_or_insecure_oidc() {
    let idp = "http://idp.corp.example/.well-known/openid-configuration";
    assert!(validate_external_url("https://idp.corp.example", false).is_ok());
    assert!(validate_external_url(idp, true).is_ok());
    let message = validate_external_url(idp, false)
        .expect_err("plaintext discovery is refused")
        .to_string();
    assert!(message.contains(ALLOW_INSECURE_OIDC_ENV), "{message}");
    assert!(validate_external_url("ftp://idp.corp.example", true).is_err());
}

#[test]
fn production_refuses_every_plaintext_console_override() {
    for flags in [NONE, PLAINTEXT, INSECURE] {
        assert!(console_transport_with_policy("http://127.0.0.1:3000", flags, false).is_err());
        assert!(console_transport_with_policy("https://console.example", flags, false).is_ok());
    }
    assert!(external_url_with_policy("http://127.0.0.1:3000", true, false).is_err());
}
