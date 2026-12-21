use super::*;
use secrecy::ExposeSecret;

#[test]
fn trust_is_managed_by_the_admin_console_unless_an_issuer_is_pinned() {
    assert_eq!(trust_mode_from(None, None), TrustMode::Managed);
    assert_eq!(
        trust_mode_from(Some("https://idp.example.com"), None),
        TrustMode::Static
    );
    assert_eq!(
        trust_mode_from(
            None,
            Some("https://idp.example.com/.well-known/openid-configuration")
        ),
        TrustMode::Static
    );
}

#[test]
fn managed_trust_requires_a_pinned_signing_key() {
    for release in [false, true] {
        assert!(trust_verification_from(None, false, false, release).is_err());
        assert!(trust_verification_from(Some("  "), false, false, release).is_err());
    }
}

#[test]
fn a_malformed_pin_is_always_refused() {
    for release in [false, true] {
        assert!(trust_verification_from(Some("not-a-pin"), false, false, release).is_err());
        assert!(trust_verification_from(Some("not-a-pin"), true, true, release).is_err());
    }
}

#[test]
fn unsigned_trust_needs_the_explicit_development_opt_out() {
    assert!(matches!(
        trust_verification_from(None, true, true, false),
        Ok(TrustVerification::Unsigned)
    ));
    assert!(trust_verification_from(None, true, false, false).is_err());
}

#[test]
fn release_builds_refuse_unsigned_trust_even_with_insecure_oidc() {
    for insecure in [false, true] {
        let message = trust_verification_from(None, true, insecure, true)
            .expect_err("release builds never accept unsigned trust")
            .to_string();
        assert!(
            message.contains("GATEWAY_ALLOW_UNSIGNED_TRUST"),
            "{message}"
        );
        assert!(message.contains("GATEWAY_CONFIG_TRUST_ANCHOR"), "{message}");
    }
}

#[test]
fn a_valid_pin_enables_signed_trust() {
    let pinned = crate::trusted_issuers::test_support::TrustSigner::new(3).pin();
    assert!(matches!(
        trust_verification_from(Some(&pinned), false, false, true),
        Ok(TrustVerification::Pinned(_))
    ));
    assert!(matches!(
        trust_verification_from(Some(&pinned), true, true, false),
        Ok(TrustVerification::Pinned(_))
    ));
    assert!(matches!(
        trust_verification_from(Some(&pinned), true, true, true),
        Ok(TrustVerification::Pinned(_))
    ));
}

#[test]
fn trust_sync_interval_defaults_and_is_clamped() {
    assert_eq!(parse_trust_sync_interval(None), Duration::from_secs(30));
    assert_eq!(parse_trust_sync_interval(Some("")), Duration::from_secs(30));
    assert_eq!(
        parse_trust_sync_interval(Some("abc")),
        Duration::from_secs(30)
    );
    assert_eq!(
        parse_trust_sync_interval(Some("1")),
        Duration::from_secs(10)
    );
    assert_eq!(
        parse_trust_sync_interval(Some("60")),
        Duration::from_secs(60)
    );
    assert_eq!(
        parse_trust_sync_interval(Some("99999")),
        Duration::from_secs(300)
    );
}

#[test]
fn managed_trust_reports_the_static_settings_it_ignores() {
    let ignored = ignored_static_settings(|name| {
        (name == "GATEWAY_OIDC_AUDIENCE" || name == ENV_OIDC_CLAIM_USER_ID)
            .then(|| "value".to_string())
    });
    assert_eq!(
        ignored,
        vec!["GATEWAY_OIDC_AUDIENCE", ENV_OIDC_CLAIM_USER_ID]
    );
}

#[test]
fn resolve_oidc_defaults_to_admin_console_local_issuer() {
    let c = resolve_oidc_config("http://localhost:5000", None, None, None, vec![]);
    assert_eq!(c.issuer.as_deref(), Some("http://localhost:5000"));
    assert_eq!(
        c.discovery_url.as_deref(),
        Some("http://localhost:5000/.well-known/openid-configuration")
    );
    assert_eq!(c.audience.as_deref(), Some("ellmgate-gateway"));
    assert!(c.additional_audiences.is_empty());
}

#[test]
fn resolve_oidc_defaults_trim_trailing_slash_on_admin_console_url() {
    let c = resolve_oidc_config("http://localhost:5000/", None, None, None, vec![]);
    assert_eq!(c.issuer.as_deref(), Some("http://localhost:5000"));
    assert_eq!(
        c.discovery_url.as_deref(),
        Some("http://localhost:5000/.well-known/openid-configuration")
    );
}

#[test]
fn resolve_oidc_seeds_the_identity_issuer_fallback_on_the_community_path() {
    let c = resolve_oidc_config("http://localhost:5000/", None, None, None, vec![]);
    assert_eq!(c.identity.issuer(), Some("http://localhost:5000"));
    assert_eq!(c.identity.tenant_id_claim(), "tid");
    assert_eq!(c.identity.user_id_claim(), None);
    assert_eq!(c.identity.tenant_directory_id(), None);
}

#[test]
fn resolve_oidc_seeds_the_identity_issuer_fallback_from_an_explicit_issuer() {
    let c = resolve_oidc_config(
        "http://localhost:5000",
        Some("https://idp.example.com/.well-known/openid-configuration".to_string()),
        Some("https://idp.example.com/v2.0".to_string()),
        Some("api://gateway".to_string()),
        vec![],
    );
    assert_eq!(c.identity.issuer(), Some("https://idp.example.com/v2.0"));
}

#[test]
fn resolve_oidc_leaves_the_identity_issuer_unset_when_no_issuer_is_resolved() {
    let c = resolve_oidc_config(
        "http://localhost:5000",
        Some("https://idp.example.com/.well-known/openid-configuration".to_string()),
        None,
        Some("api://gateway".to_string()),
        vec![],
    );
    assert_eq!(c.issuer, None);
    assert_eq!(c.identity.issuer(), None);
}

#[test]
fn resolve_oidc_community_allows_audience_override() {
    let c = resolve_oidc_config(
        "http://localhost:5000",
        None,
        None,
        Some("custom-audience".to_string()),
        vec![],
    );
    assert_eq!(c.audience.as_deref(), Some("custom-audience"));
}

#[test]
fn resolve_oidc_prefers_explicit_enterprise_idp() {
    let c = resolve_oidc_config(
        "http://localhost:5000",
        Some("https://idp.example.com/.well-known/openid-configuration".to_string()),
        Some("https://idp.example.com/v2.0".to_string()),
        Some("api://gateway".to_string()),
        vec!["extra-aud".to_string()],
    );
    assert_eq!(c.issuer.as_deref(), Some("https://idp.example.com/v2.0"));
    assert_eq!(
        c.discovery_url.as_deref(),
        Some("https://idp.example.com/.well-known/openid-configuration")
    );
    assert_eq!(c.audience.as_deref(), Some("api://gateway"));
    assert_eq!(c.additional_audiences, vec!["extra-aud".to_string()]);
}

#[test]
fn the_refusal_audit_window_cap_defaults_and_stays_within_bounds() {
    use crate::device_assertion::audit::{DEFAULT_MAX_WINDOWS, MAX_MAX_WINDOWS, MIN_MAX_WINDOWS};
    assert_eq!(
        parse_audit_max_windows(None).ok(),
        Some(DEFAULT_MAX_WINDOWS)
    );
    assert_eq!(
        parse_audit_max_windows(Some("  ")).ok(),
        Some(DEFAULT_MAX_WINDOWS)
    );
    assert_eq!(parse_audit_max_windows(Some(" 50000 ")).ok(), Some(50_000));
    assert_eq!(
        parse_audit_max_windows(Some(&MIN_MAX_WINDOWS.to_string())).ok(),
        Some(MIN_MAX_WINDOWS)
    );
    assert_eq!(
        parse_audit_max_windows(Some(&MAX_MAX_WINDOWS.to_string())).ok(),
        Some(MAX_MAX_WINDOWS)
    );
    for bad in ["0", "99", "1000001", "lots", "-5"] {
        assert!(parse_audit_max_windows(Some(bad)).is_err(), "{bad}");
    }
}

#[test]
fn parse_u32_positive_uses_default_when_unset_or_blank() {
    assert_eq!(parse_u32_positive("X", None, 300).unwrap(), 300);
    assert_eq!(parse_u32_positive("X", Some(""), 300).unwrap(), 300);
    assert_eq!(parse_u32_positive("X", Some("   "), 300).unwrap(), 300);
}

#[test]
fn parse_u32_positive_accepts_valid_override() {
    assert_eq!(parse_u32_positive("X", Some("120"), 300).unwrap(), 120);
    assert_eq!(parse_u32_positive("X", Some(" 75 "), 300).unwrap(), 75);
}

#[test]
fn parse_u32_positive_rejects_zero() {
    let err = parse_u32_positive("GATEWAY_REQUESTS_PER_USER_PER_MINUTE", Some("0"), 300)
        .expect_err("0 must be rejected — would 429 the whole fleet");
    assert!(err.to_string().contains("greater than 0"));
}

#[test]
fn parse_u32_positive_rejects_non_numeric() {
    assert!(parse_u32_positive("X", Some("lots"), 300).is_err());
    assert!(parse_u32_positive("X", Some("-5"), 300).is_err());
}

#[test]
fn parse_bool_defaults_false() {
    assert!(!parse_bool("GATEWAY_FEATURE_FLAG", None, false));
    assert!(!parse_bool("GATEWAY_FEATURE_FLAG", Some(""), false));
}

#[test]
fn parse_bool_accepts_truthy_and_falsy_values() {
    assert!(parse_bool("GATEWAY_FEATURE_FLAG", Some("true"), false));
    assert!(parse_bool("GATEWAY_FEATURE_FLAG", Some("1"), false));
    assert!(!parse_bool("GATEWAY_FEATURE_FLAG", Some("false"), true));
    assert!(!parse_bool("GATEWAY_FEATURE_FLAG", Some("0"), true));
}

fn only(name: &str) -> DevSecuritySwitches {
    DevSecuritySwitches {
        allow_no_audience: name == "audience",
        allow_no_issuer: name == "issuer",
        allow_superuser_db: name == "superuser",
    }
}

#[test]
fn release_builds_refuse_each_dev_security_switch() {
    for (switch, env) in [
        ("audience", "GATEWAY_OIDC_ALLOW_NO_AUDIENCE"),
        ("issuer", "GATEWAY_OIDC_ALLOW_NO_ISSUER"),
        ("superuser", "GATEWAY_ALLOW_SUPERUSER_DB"),
    ] {
        let error = dev_security_switches_from(only(switch), true)
            .expect_err("release builds must refuse every dev security switch");
        let message = error.to_string();
        assert!(message.contains(env), "{message}");
        assert!(
            !message.contains("GATEWAY_ALLOW_INSECURE_OIDC"),
            "{message}"
        );
    }
}

#[test]
fn debug_builds_honour_dev_security_switches() {
    for switch in ["audience", "issuer", "superuser"] {
        assert_eq!(
            dev_security_switches_from(only(switch), false).ok(),
            Some(only(switch))
        );
    }
}

#[test]
fn release_builds_name_every_refused_switch() {
    let all = DevSecuritySwitches {
        allow_no_audience: true,
        allow_no_issuer: true,
        allow_superuser_db: true,
    };
    let message = dev_security_switches_from(all, true)
        .expect_err("refused")
        .to_string();
    for env in [
        "GATEWAY_OIDC_ALLOW_NO_AUDIENCE",
        "GATEWAY_OIDC_ALLOW_NO_ISSUER",
        "GATEWAY_ALLOW_SUPERUSER_DB",
    ] {
        assert!(message.contains(env), "{message}");
    }
}

#[test]
fn no_dev_security_switch_is_always_accepted() {
    for release in [false, true] {
        assert_eq!(
            dev_security_switches_from(DevSecuritySwitches::default(), release).ok(),
            Some(DevSecuritySwitches::default())
        );
    }
}

#[test]
fn entitlement_settings_fail_startup_when_malformed() {
    assert!(validate_entitlement_settings(|_| None).is_ok());
    let bad_pem = validate_entitlement_settings(|name| {
        (name == "GATEWAY_ENTITLEMENT_PUBLIC_KEY_PEM").then(|| "not a pem".to_string())
    })
    .expect_err("malformed PEM must stop startup");
    assert!(
        bad_pem
            .to_string()
            .contains("GATEWAY_ENTITLEMENT_PUBLIC_KEY_PEM")
    );
    let bad_tenant = validate_entitlement_settings(|name| {
        (name == "GATEWAY_ENTITLEMENT_TENANT_ID").then(|| "not-a-uuid".to_string())
    })
    .expect_err("malformed tenant must stop startup");
    assert!(
        bad_tenant
            .to_string()
            .contains("GATEWAY_ENTITLEMENT_TENANT_ID")
    );
    let bad_set = validate_entitlement_settings(|name| {
        (name == "GATEWAY_ENTITLEMENT_PUBLIC_KEYS").then(|| "[]".to_string())
    })
    .expect_err("an empty key set must stop startup");
    assert!(
        bad_set
            .to_string()
            .contains("GATEWAY_ENTITLEMENT_PUBLIC_KEYS")
    );
}

#[test]
fn service_tokens_are_one_secret_per_direction() {
    let inbound = "c".repeat(32);
    let outbound = "g".repeat(32);
    let tokens = service_tokens_from(Some(outbound.as_str()), Some(inbound.as_str()))
        .expect("distinct tokens of the minimum length are accepted");
    assert_eq!(tokens.gateway_to_console.expose_secret(), outbound);
    assert_eq!(tokens.console_to_gateway.expose_secret(), inbound);
}

#[test]
fn the_same_secret_in_both_directions_is_refused() {
    let shared = "s".repeat(40);
    let error = service_tokens_from(Some(shared.as_str()), Some(format!(" {shared} ").as_str()))
        .expect_err("one shared secret must not configure both directions");
    assert!(error.to_string().contains("must be different"));
}

#[test]
fn a_missing_or_short_service_token_is_refused() {
    let good = "g".repeat(32);
    let short = "s".repeat(31);
    for (outbound, inbound, name) in [
        (None, Some(good.as_str()), GATEWAY_TO_CONSOLE_TOKEN_ENV),
        (Some(good.as_str()), None, CONSOLE_TO_GATEWAY_TOKEN_ENV),
        (
            Some(short.as_str()),
            Some(good.as_str()),
            GATEWAY_TO_CONSOLE_TOKEN_ENV,
        ),
        (
            Some(good.as_str()),
            Some(short.as_str()),
            CONSOLE_TO_GATEWAY_TOKEN_ENV,
        ),
        (
            Some("   "),
            Some(good.as_str()),
            GATEWAY_TO_CONSOLE_TOKEN_ENV,
        ),
    ] {
        let error = service_tokens_from(outbound, inbound).expect_err("refused");
        assert!(error.to_string().contains(name), "{error}");
    }
}

#[test]
fn the_retired_shared_service_token_is_not_read() {
    let source = include_str!("config.rs");
    assert!(!source.contains(concat!("GATEWAY_", "SERVICE_TOKEN")));
}

#[test]
fn metrics_listen_on_loopback_by_default_and_never_share_the_public_port() -> Result<()> {
    let public = SocketAddr::from_str("0.0.0.0:8787")?;
    assert_eq!(
        metrics_bind_addr(public, None)?,
        SocketAddr::from_str("127.0.0.1:9464")?
    );
    assert_eq!(
        metrics_bind_addr(public, Some(" 0.0.0.0:9100 "))?,
        SocketAddr::from_str("0.0.0.0:9100")?
    );
    assert!(metrics_bind_addr(public, Some("0.0.0.0:8787")).is_err());
    assert!(metrics_bind_addr(public, Some("not an address")).is_err());
    Ok(())
}

#[test]
fn proxy_trust_is_explicit_on_direct_tls_and_can_be_disabled_in_both_modes() {
    for tls in [true, false] {
        assert!(parse_trusted_proxies(Some("none"), tls).unwrap().is_empty());
        assert!(parse_trusted_proxies(Some("none,127.0.0.1/32"), tls).is_err());
        assert_eq!(
            parse_trusted_proxies(Some("172.16.4.5/32"), tls)
                .unwrap()
                .len(),
            1
        );
    }
    assert!(parse_trusted_proxies(None, true).unwrap().is_empty());
    assert!(!parse_trusted_proxies(None, false).unwrap().is_empty());
}
