use secrecy::{ExposeSecret, SecretString};
use thiserror::Error;
use tracing::warn;
use url::Url;

use crate::http_body_limit::read_body_capped;

use super::client_auth::{authenticate, client_authentication};
use super::egress::EgressGuard;
use super::token::loggable_error_code;

const MAX_REVOCATION_RESPONSE_BYTES: usize = 16 * 1024;

pub const TOKEN_TYPE_HINT_ACCESS: &str = "access_token";
pub const TOKEN_TYPE_HINT_REFRESH: &str = "refresh_token";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum RevocationRefusal {
    #[error("the revocation endpoint is not a permitted egress target")]
    EgressRefused,
    #[error("the revocation endpoint could not be reached")]
    Unreachable,
    #[error("the revocation endpoint refused the request")]
    Rejected,
    #[error("the configured client authentication cannot be used")]
    ClientAuthUnusable,
}

pub struct TokenRevocation<'a> {
    pub revocation_endpoint: &'a str,
    pub token: &'a SecretString,
    pub token_type_hint: &'a str,
    pub client_id: &'a str,
    pub client_secret: Option<&'a SecretString>,
    pub token_endpoint_auth_method: &'a str,
}

#[must_use]
pub fn revocation_request_form(token: &str, token_type_hint: &str) -> Vec<(String, String)> {
    vec![
        ("token".to_string(), token.to_string()),
        ("token_type_hint".to_string(), token_type_hint.to_string()),
    ]
}

pub async fn revoke(
    http: &reqwest::Client,
    egress: &EgressGuard,
    request: TokenRevocation<'_>,
) -> Result<(), RevocationRefusal> {
    let url =
        Url::parse(request.revocation_endpoint).map_err(|_| RevocationRefusal::EgressRefused)?;

    let authentication =
        client_authentication(request.token_endpoint_auth_method, request.client_secret)
            .map_err(|_| RevocationRefusal::ClientAuthUnusable)?;
    let builder = authenticate(
        http.post(url)
            .header(reqwest::header::ACCEPT, "application/json"),
        revocation_request_form(request.token.expose_secret(), request.token_type_hint),
        request.client_id,
        &authentication,
    )
    .map_err(|_| RevocationRefusal::ClientAuthUnusable)?;

    let response = egress.send(builder).await.map_err(|error| match error {
        super::egress::EgressSendError::Refused(_) => RevocationRefusal::EgressRefused,
        super::egress::EgressSendError::Transport => RevocationRefusal::Unreachable,
    })?;
    let status = response.status();
    if status.is_success() {
        return Ok(());
    }

    let body = read_body_capped(response, MAX_REVOCATION_RESPONSE_BYTES)
        .await
        .unwrap_or_default();
    warn!(
        event = "mcp_oauth_revocation_endpoint_error",
        status = status.as_u16(),
        provider_error = loggable_error_code(&provider_error_code(&body)),
        "mcp oauth revocation endpoint refused the request"
    );
    Err(RevocationRefusal::Rejected)
}

fn provider_error_code(body: &[u8]) -> String {
    serde_json::from_slice::<serde_json::Value>(body)
        .ok()
        .and_then(|document| {
            document
                .get("error")
                .and_then(serde_json::Value::as_str)
                .map(str::to_string)
        })
        .or_else(|| {
            url::form_urlencoded::parse(body)
                .find(|(key, _)| key == "error")
                .map(|(_, value)| value.to_string())
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use std::io;
    use std::sync::{Arc, Mutex};

    use tracing_subscriber::fmt::MakeWriter;

    use super::super::client_auth::METHOD_CLIENT_SECRET_BASIC;
    use super::super::test_support::{MockBehaviour, spawn_mock_provider};
    use super::*;

    const ACCESS: &str = "gho_liveaccesstokenmaterial";
    const REFRESH: &str = "rt_liverefreshmaterial";
    const CLIENT_SECRET: &str = "cs_liveclientsecretmaterial";

    fn http() -> reqwest::Client {
        reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(5))
            .build()
            .expect("client")
    }

    fn form_value<'a>(form: &'a [(String, String)], key: &str) -> Option<&'a str> {
        form.iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value.as_str())
    }

    #[test]
    fn the_form_names_the_token_and_the_slot_it_came_from() {
        let form = revocation_request_form(REFRESH, TOKEN_TYPE_HINT_REFRESH);
        assert_eq!(form_value(&form, "token"), Some(REFRESH));
        assert_eq!(
            form_value(&form, "token_type_hint"),
            Some(TOKEN_TYPE_HINT_REFRESH)
        );
        assert_eq!(form_value(&form, "client_secret"), None);
    }

    #[tokio::test]
    async fn a_revocation_posts_the_token_to_the_advertised_endpoint() {
        let provider = spawn_mock_provider(MockBehaviour::default())
            .await
            .expect("mock provider");
        let endpoint = format!("{}revoke", provider.base);

        revoke(
            &http(),
            &EgressGuard::allowing_private(),
            TokenRevocation {
                revocation_endpoint: &endpoint,
                token: &SecretString::from(REFRESH),
                token_type_hint: TOKEN_TYPE_HINT_REFRESH,
                client_id: "Iv1.abc",
                client_secret: None,
                token_endpoint_auth_method: "none",
            },
        )
        .await
        .expect("revocation accepted");

        let forms = provider.revocation_request_forms();
        assert_eq!(forms.len(), 1);
        assert_eq!(form_value(&forms[0], "token"), Some(REFRESH));
        assert_eq!(
            form_value(&forms[0], "token_type_hint"),
            Some(TOKEN_TYPE_HINT_REFRESH)
        );
    }

    #[tokio::test]
    async fn a_client_secret_post_client_carries_its_secret_in_the_form() {
        let provider = spawn_mock_provider(MockBehaviour::default())
            .await
            .expect("mock provider");
        let endpoint = format!("{}revoke", provider.base);

        revoke(
            &http(),
            &EgressGuard::allowing_private(),
            TokenRevocation {
                revocation_endpoint: &endpoint,
                token: &SecretString::from(ACCESS),
                token_type_hint: TOKEN_TYPE_HINT_ACCESS,
                client_id: "Iv1.abc",
                client_secret: Some(&SecretString::from(CLIENT_SECRET)),
                token_endpoint_auth_method: "client_secret_post",
            },
        )
        .await
        .expect("revocation accepted");

        let forms = provider.revocation_request_forms();
        assert_eq!(form_value(&forms[0], "client_secret"), Some(CLIENT_SECRET));
        assert!(provider.revocation_authorization_headers()[0].is_none());
    }

    #[tokio::test]
    async fn a_client_secret_basic_client_authenticates_by_header_and_never_by_form() {
        let provider = spawn_mock_provider(MockBehaviour::default())
            .await
            .expect("mock provider");
        let endpoint = format!("{}revoke", provider.base);

        revoke(
            &http(),
            &EgressGuard::allowing_private(),
            TokenRevocation {
                revocation_endpoint: &endpoint,
                token: &SecretString::from(ACCESS),
                token_type_hint: TOKEN_TYPE_HINT_ACCESS,
                client_id: "Iv1.abc",
                client_secret: Some(&SecretString::from(CLIENT_SECRET)),
                token_endpoint_auth_method: METHOD_CLIENT_SECRET_BASIC,
            },
        )
        .await
        .expect("revocation accepted");

        let forms = provider.revocation_request_forms();
        assert_eq!(form_value(&forms[0], "client_secret"), None);
        assert_eq!(
            form_value(&forms[0], "client_id"),
            None,
            "RFC 6749 section 2.3 allows one client authentication method per request"
        );
        assert!(
            provider.revocation_authorization_headers()[0]
                .as_deref()
                .is_some_and(|header| header.starts_with("Basic "))
        );
    }

    #[tokio::test]
    async fn an_unknown_client_auth_method_is_refused_before_any_request() {
        let provider = spawn_mock_provider(MockBehaviour::default())
            .await
            .expect("mock provider");
        let endpoint = format!("{}revoke", provider.base);

        let refusal = revoke(
            &http(),
            &EgressGuard::allowing_private(),
            TokenRevocation {
                revocation_endpoint: &endpoint,
                token: &SecretString::from(ACCESS),
                token_type_hint: TOKEN_TYPE_HINT_ACCESS,
                client_id: "Iv1.abc",
                client_secret: Some(&SecretString::from(CLIENT_SECRET)),
                token_endpoint_auth_method: "private_key_jwt",
            },
        )
        .await
        .expect_err("an unsupported method must fail closed");

        assert_eq!(refusal, RevocationRefusal::ClientAuthUnusable);
        assert!(provider.revocation_request_forms().is_empty());
    }

    #[tokio::test]
    async fn a_public_client_never_presents_a_configured_secret_on_revocation() {
        let provider = spawn_mock_provider(MockBehaviour::default())
            .await
            .expect("mock provider");
        let endpoint = format!("{}revoke", provider.base);

        revoke(
            &http(),
            &EgressGuard::allowing_private(),
            TokenRevocation {
                revocation_endpoint: &endpoint,
                token: &SecretString::from(ACCESS),
                token_type_hint: TOKEN_TYPE_HINT_ACCESS,
                client_id: "Iv1.abc",
                client_secret: Some(&SecretString::from(CLIENT_SECRET)),
                token_endpoint_auth_method: "none",
            },
        )
        .await
        .expect("revocation accepted");

        let forms = provider.revocation_request_forms();
        assert_eq!(form_value(&forms[0], "client_id"), Some("Iv1.abc"));
        assert_eq!(form_value(&forms[0], "client_secret"), None);
        assert!(provider.revocation_authorization_headers()[0].is_none());
    }

    #[tokio::test]
    async fn an_endpoint_that_is_not_a_permitted_egress_target_is_refused_before_any_request() {
        let provider = spawn_mock_provider(MockBehaviour::default())
            .await
            .expect("mock provider");
        let endpoint = format!("{}revoke", provider.base);

        let refusal = revoke(
            &http(),
            &EgressGuard::public_only(),
            TokenRevocation {
                revocation_endpoint: &endpoint,
                token: &SecretString::from(ACCESS),
                token_type_hint: TOKEN_TYPE_HINT_ACCESS,
                client_id: "Iv1.abc",
                client_secret: None,
                token_endpoint_auth_method: "none",
            },
        )
        .await
        .expect_err("a loopback endpoint must be refused");

        assert_eq!(refusal, RevocationRefusal::EgressRefused);
        assert!(provider.revocation_request_forms().is_empty());
    }

    #[tokio::test]
    async fn an_unreachable_provider_is_a_transport_refusal_not_a_rejection() {
        let refusal = revoke(
            &http(),
            &EgressGuard::allowing_private(),
            TokenRevocation {
                revocation_endpoint: "http://127.0.0.1:1/revoke",
                token: &SecretString::from(ACCESS),
                token_type_hint: TOKEN_TYPE_HINT_ACCESS,
                client_id: "Iv1.abc",
                client_secret: None,
                token_endpoint_auth_method: "none",
            },
        )
        .await
        .expect_err("a closed port must refuse");

        assert_eq!(refusal, RevocationRefusal::Unreachable);
    }

    #[derive(Clone)]
    struct SharedBuffer(Arc<Mutex<Vec<u8>>>);

    impl io::Write for SharedBuffer {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0
                .lock()
                .map_err(|_| io::Error::other("poisoned"))?
                .extend_from_slice(buf);
            Ok(buf.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    impl<'a> MakeWriter<'a> for SharedBuffer {
        type Writer = Self;

        fn make_writer(&'a self) -> Self::Writer {
            self.clone()
        }
    }

    #[tokio::test]
    async fn a_refusal_never_relays_the_provider_s_own_body_into_a_log_line() {
        let hostile = r#"{"error":"tenant=00000000 leaked <script>alert(1)</script>","error_description":"SELECT * FROM mcp_user_credentials"}"#;
        let provider = spawn_mock_provider(MockBehaviour {
            revocation_status: Some(400),
            revocation_body_raw: Some(hostile.to_string()),
            ..MockBehaviour::default()
        })
        .await
        .expect("mock provider");
        let endpoint = format!("{}revoke", provider.base);

        let buffer = SharedBuffer(Arc::new(Mutex::new(Vec::new())));
        let subscriber = tracing_subscriber::fmt()
            .with_writer(buffer.clone())
            .with_max_level(tracing::Level::TRACE)
            .with_ansi(false)
            .finish();
        let capture = tracing::subscriber::set_default(subscriber);

        let refusal = revoke(
            &http(),
            &EgressGuard::allowing_private(),
            TokenRevocation {
                revocation_endpoint: &endpoint,
                token: &SecretString::from(REFRESH),
                token_type_hint: TOKEN_TYPE_HINT_REFRESH,
                client_id: "Iv1.abc",
                client_secret: Some(&SecretString::from(CLIENT_SECRET)),
                token_endpoint_auth_method: "client_secret_post",
            },
        )
        .await
        .expect_err("a 400 must refuse");
        drop(capture);

        assert_eq!(refusal, RevocationRefusal::Rejected);
        let rendered = String::from_utf8_lossy(&buffer.0.lock().expect("buffer")).to_string();
        assert!(
            rendered.contains("mcp_oauth_revocation_endpoint_error"),
            "the refusal must still be recorded: {rendered}"
        );
        for forbidden in [
            "leaked",
            "<script>",
            "SELECT",
            "mcp_user_credentials",
            REFRESH,
            CLIENT_SECRET,
        ] {
            assert!(
                !rendered.contains(forbidden),
                "log line relayed {forbidden:?} from an upstream body: {rendered}"
            );
        }
    }

    #[test]
    fn refusals_carry_no_provider_supplied_payload() {
        for refusal in [
            RevocationRefusal::EgressRefused,
            RevocationRefusal::Unreachable,
            RevocationRefusal::Rejected,
            RevocationRefusal::ClientAuthUnusable,
        ] {
            let rendered = refusal.to_string();
            assert!(
                !rendered.contains('{') && !rendered.contains('"'),
                "revocation refusals are fixed strings so a provider body can never be \
                 relayed through them: {rendered}"
            );
        }
    }

    #[test]
    fn a_hostile_error_code_is_reduced_to_the_unrecognised_marker() {
        let hostile = br#"{"error":"drop table mcp_user_credentials"}"#;
        assert_eq!(
            loggable_error_code(&provider_error_code(hostile)),
            "unrecognised"
        );
        assert_eq!(
            loggable_error_code(&provider_error_code(b"error=unsupported_token_type")),
            "unsupported_token_type"
        );
        assert_eq!(
            loggable_error_code(&provider_error_code(b"")),
            "unrecognised"
        );
    }
}
