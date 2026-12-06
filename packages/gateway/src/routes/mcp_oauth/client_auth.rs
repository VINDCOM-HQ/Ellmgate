use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use reqwest::header::HeaderValue;
use secrecy::{ExposeSecret, SecretString};
use thiserror::Error;

pub const METHOD_NONE: &str = "none";
pub const METHOD_CLIENT_SECRET_POST: &str = "client_secret_post";
pub const METHOD_CLIENT_SECRET_BASIC: &str = "client_secret_basic";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum ClientAuthRefusal {
    #[error("the configured token endpoint auth method is not supported")]
    UnsupportedMethod,
    #[error("the configured token endpoint auth method needs a client secret")]
    SecretMissing,
    #[error("the client credentials cannot be carried in an authorization header")]
    CredentialUnencodable,
}

pub enum ClientAuthentication<'a> {
    Public,
    SecretPost(&'a SecretString),
    SecretBasic(&'a SecretString),
}

pub fn client_authentication<'a>(
    method: &str,
    secret: Option<&'a SecretString>,
) -> Result<ClientAuthentication<'a>, ClientAuthRefusal> {
    let usable_secret = secret.filter(|value| !value.expose_secret().is_empty());
    match method {
        METHOD_NONE => Ok(ClientAuthentication::Public),
        METHOD_CLIENT_SECRET_POST => usable_secret
            .map(ClientAuthentication::SecretPost)
            .ok_or(ClientAuthRefusal::SecretMissing),
        METHOD_CLIENT_SECRET_BASIC => usable_secret
            .map(ClientAuthentication::SecretBasic)
            .ok_or(ClientAuthRefusal::SecretMissing),
        _ => Err(ClientAuthRefusal::UnsupportedMethod),
    }
}

fn form_encoded(raw: &str) -> String {
    url::form_urlencoded::byte_serialize(raw.as_bytes()).collect()
}

fn basic_authorization_value(
    client_id: &str,
    secret: &SecretString,
) -> Result<HeaderValue, ClientAuthRefusal> {
    let credentials = format!(
        "{}:{}",
        form_encoded(client_id),
        form_encoded(secret.expose_secret())
    );
    let mut value = HeaderValue::from_str(&format!("Basic {}", STANDARD.encode(credentials)))
        .map_err(|_| ClientAuthRefusal::CredentialUnencodable)?;
    value.set_sensitive(true);
    Ok(value)
}

fn identified_form(
    form: Vec<(String, String)>,
    client_id: &str,
    secret: Option<&SecretString>,
) -> Vec<(String, String)> {
    form.into_iter()
        .chain(std::iter::once((
            "client_id".to_string(),
            client_id.to_string(),
        )))
        .chain(secret.map(|value| {
            (
                "client_secret".to_string(),
                value.expose_secret().to_string(),
            )
        }))
        .collect()
}

pub fn authenticate(
    builder: reqwest::RequestBuilder,
    form: Vec<(String, String)>,
    client_id: &str,
    authentication: &ClientAuthentication<'_>,
) -> Result<reqwest::RequestBuilder, ClientAuthRefusal> {
    match authentication {
        ClientAuthentication::Public => Ok(builder.form(&identified_form(form, client_id, None))),
        ClientAuthentication::SecretPost(secret) => {
            Ok(builder.form(&identified_form(form, client_id, Some(secret))))
        }
        ClientAuthentication::SecretBasic(secret) => Ok(builder
            .header(
                reqwest::header::AUTHORIZATION,
                basic_authorization_value(client_id, secret)?,
            )
            .form(&form)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn secret(value: &str) -> SecretString {
        SecretString::from(value.to_string())
    }

    fn decoded_basic(value: &HeaderValue) -> String {
        let encoded = value
            .to_str()
            .expect("ascii header")
            .strip_prefix("Basic ")
            .expect("basic scheme");
        String::from_utf8(STANDARD.decode(encoded).expect("base64")).expect("utf8")
    }

    #[test]
    fn basic_credentials_are_form_encoded_before_base64() {
        let header =
            basic_authorization_value("client:one", &secret("s3cr et+/%")).expect("header");
        assert_eq!(decoded_basic(&header), "client%3Aone:s3cr+et%2B%2F%25");
    }

    #[test]
    fn plain_credentials_survive_form_encoding_unchanged() {
        let header = basic_authorization_value("Iv1.abc", &secret("abc123")).expect("header");
        assert_eq!(decoded_basic(&header), "Iv1.abc:abc123");
    }

    #[test]
    fn an_unknown_method_fails_closed() {
        for method in [
            "private_key_jwt",
            "tls_client_auth",
            "",
            "CLIENT_SECRET_BASIC",
        ] {
            assert!(
                matches!(
                    client_authentication(method, Some(&secret("x"))),
                    Err(ClientAuthRefusal::UnsupportedMethod)
                ),
                "{method:?} must never fall through to another method"
            );
        }
    }

    #[test]
    fn a_secret_method_without_a_secret_fails_closed() {
        for method in [METHOD_CLIENT_SECRET_POST, METHOD_CLIENT_SECRET_BASIC] {
            assert!(matches!(
                client_authentication(method, None),
                Err(ClientAuthRefusal::SecretMissing)
            ));
            assert!(matches!(
                client_authentication(method, Some(&secret(""))),
                Err(ClientAuthRefusal::SecretMissing)
            ));
        }
    }

    #[test]
    fn a_public_client_never_presents_a_configured_secret() {
        assert!(matches!(
            client_authentication(METHOD_NONE, Some(&secret("x"))),
            Ok(ClientAuthentication::Public)
        ));
    }

    fn sent_request(authentication: &ClientAuthentication<'_>) -> reqwest::Request {
        let builder = reqwest::Client::new().post("https://as.example.com/token");
        authenticate(
            builder,
            vec![("grant_type".to_string(), "refresh_token".to_string())],
            "client-1",
            authentication,
        )
        .expect("authenticated")
        .build()
        .expect("request")
    }

    fn body_pairs(request: &reqwest::Request) -> Vec<(String, String)> {
        let bytes = request
            .body()
            .and_then(reqwest::Body::as_bytes)
            .expect("buffered body");
        url::form_urlencoded::parse(bytes).into_owned().collect()
    }

    fn has_key(pairs: &[(String, String)], key: &str) -> bool {
        pairs.iter().any(|(name, _)| name == key)
    }

    #[test]
    fn basic_authentication_is_the_only_method_on_the_request() {
        let value = secret("abc");
        let request = sent_request(&ClientAuthentication::SecretBasic(&value));
        let pairs = body_pairs(&request);
        let header = request
            .headers()
            .get(reqwest::header::AUTHORIZATION)
            .expect("basic header");
        assert!(header.is_sensitive());
        assert_eq!(decoded_basic(header), "client-1:abc");
        assert!(!has_key(&pairs, "client_id"));
        assert!(!has_key(&pairs, "client_secret"));
    }

    #[test]
    fn post_authentication_carries_the_identity_in_the_body_only() {
        let value = secret("abc");
        let request = sent_request(&ClientAuthentication::SecretPost(&value));
        let pairs = body_pairs(&request);
        assert!(
            !request
                .headers()
                .contains_key(reqwest::header::AUTHORIZATION)
        );
        assert!(has_key(&pairs, "client_id"));
        assert!(has_key(&pairs, "client_secret"));
    }

    #[test]
    fn a_public_client_identifies_itself_without_a_secret() {
        let request = sent_request(&ClientAuthentication::Public);
        let pairs = body_pairs(&request);
        assert!(
            !request
                .headers()
                .contains_key(reqwest::header::AUTHORIZATION)
        );
        assert!(has_key(&pairs, "client_id"));
        assert!(!has_key(&pairs, "client_secret"));
    }
}
