use ellmgate_engine_api::enrollment::{
    SignInClientIds, SignInEdition, SignInProvider, SignInSettings, SignInTokenExchange,
};

use super::*;

fn settings(provider: SignInProvider, issuer: &str) -> SignInSettings {
    SignInSettings {
        console_url: String::from("https://console.example.com"),
        edition: if provider == SignInProvider::Local {
            SignInEdition::Community
        } else {
            SignInEdition::Enterprise
        },
        provider,
        issuer: String::from(issuer),
        client_ids: SignInClientIds {
            desktop: String::from("desktop-client"),
            tui: String::from("tui-client"),
            vscode: String::from("vscode-client"),
        },
        scopes: vec![
            String::from("openid"),
            String::from("api://ellmgate/access"),
        ],
        api_audience: String::from("api://ellmgate"),
        token_exchange: None,
    }
}

fn exchange(endpoint: &str) -> Option<SignInTokenExchange> {
    Some(SignInTokenExchange {
        token_endpoint: String::from(endpoint),
        subject_token_type: String::from("urn:ietf:params:oauth:token-type:id_token"),
    })
}

#[test]
fn an_identity_provider_is_discovered_from_its_issuer_with_the_desktop_client() {
    assert_eq!(
        settings_from(
            settings(SignInProvider::Entra, "https://login.example.com/t/v2.0/"),
            false
        ),
        Ok(SsoSettings {
            discovery_url: String::from(
                "https://login.example.com/t/v2.0/.well-known/openid-configuration"
            ),
            client_id: String::from("desktop-client"),
            scopes: vec![
                String::from("openid"),
                String::from("api://ellmgate/access")
            ],
            tenant_id: None,
            provider: Some(IdentityProvider::Entra),
            source: Source::Enterprise,
            token_exchange: None,
        })
    );
}

#[test]
fn the_console_local_issuer_is_a_community_sign_in() {
    let local = settings_from(
        settings(SignInProvider::Local, "https://console.example.com"),
        false,
    );
    assert_eq!(
        local.map(|method| (method.provider, method.source, method.discovery_url)),
        Ok((
            None,
            Source::Community,
            String::from("https://console.example.com/.well-known/openid-configuration")
        ))
    );
}

#[test]
fn google_workspace_sign_ins_carry_the_console_token_exchange() {
    let mut google = settings(SignInProvider::Google, "https://accounts.google.com");
    google.token_exchange = exchange("https://console.example.com/api/oidc/token");
    assert_eq!(
        settings_from(google, false).map(|method| method.token_exchange),
        Ok(Some(String::from(
            "https://console.example.com/api/oidc/token"
        )))
    );
}

#[test]
fn an_insecure_issuer_or_exchange_endpoint_is_refused() {
    assert_eq!(
        settings_from(
            settings(SignInProvider::Okta, "http://login.example.com"),
            false
        ),
        Err(SignInFailure::NotConfigured)
    );
    let mut google = settings(SignInProvider::Google, "https://accounts.google.com");
    google.token_exchange = exchange("http://console.example.com/api/oidc/token");
    assert_eq!(
        settings_from(google, false),
        Err(SignInFailure::NotConfigured)
    );
}

#[test]
fn engine_refusals_of_the_settings_map_to_typed_failures() {
    let envelope = |code: &str, status: u16| {
        format!(r#"{{"error":{{"code":"{code}","message":"x","status":{status}}}}}"#)
    };
    for (status, code, expected) in [
        (403, "enrolled_device_required", SignInFailure::NoConsole),
        (503, "console_unavailable", SignInFailure::Unreachable),
        (
            502,
            "sign_in_settings_unverified",
            SignInFailure::UntrustedConsole,
        ),
        (409, "console_mismatch", SignInFailure::ConsoleMismatch),
        (
            502,
            "console_misconfigured",
            SignInFailure::ConsoleMisconfigured,
        ),
        (400, "insecure_console", SignInFailure::InsecureConsole),
        (
            502,
            "console_response_too_large",
            SignInFailure::ConsoleInvalidResponse,
        ),
        (409, "console_not_configured", SignInFailure::NoConsole),
        (
            403,
            "trust_store_set_aside",
            SignInFailure::TrustStoreSetAside,
        ),
        (
            409,
            "enrolled_console_mismatch",
            SignInFailure::EnrolledConsoleMismatch,
        ),
        (
            409,
            "machine_policy_invalid",
            SignInFailure::MachinePolicyInvalid,
        ),
        (
            503,
            "enrollment_state_unavailable",
            SignInFailure::KeystoreUnavailable,
        ),
        (500, "internal_error", SignInFailure::EngineUnavailable),
    ] {
        assert_eq!(
            crate::sign_in_settings::settings_reply(status, &envelope(code, status)).err(),
            Some(expected),
            "{code}"
        );
    }
    assert_eq!(
        crate::sign_in_settings::settings_reply(200, "not json").err(),
        Some(SignInFailure::EngineUnavailable)
    );
}
