use ellmgate_engine_api::enrollment::{SignInProvider, SignInSettings};

pub const DEFAULT_REDIRECT_URI: &str = "https://127.0.0.1:19284/auth/callback";

const DISCOVERY_SUFFIX: &str = "/.well-known/openid-configuration";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IdpType {
    Oidc,
    Local,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AuthConfig {
    pub admin_console_url: String,
    pub idp_type: IdpType,
    pub client_id: String,
    pub discovery_url: Option<String>,
    pub tenant_id: Option<String>,
    pub scopes: Vec<String>,
    pub redirect_uri: String,
    pub token_exchange: Option<String>,
}

fn loopback(url: &reqwest::Url) -> bool {
    let host = url.host_str().unwrap_or_default();
    host == "localhost"
        || host
            .trim_start_matches('[')
            .trim_end_matches(']')
            .parse::<std::net::IpAddr>()
            .is_ok_and(|address| address.is_loopback())
}

fn secure(raw: &str) -> Option<reqwest::Url> {
    let url = reqwest::Url::parse(raw).ok()?;
    let transport = url.scheme() == "https"
        || (ellmgate_engine_api::launch::development_transport()
            && url.scheme() == "http"
            && loopback(&url));
    let clean = url.query().is_none()
        && url.fragment().is_none()
        && url.username().is_empty()
        && url.password().is_none();
    (transport && clean).then_some(url)
}

pub fn from_settings(settings: SignInSettings) -> Option<AuthConfig> {
    let issuer = secure(&settings.issuer)?;
    let token_exchange = match settings.token_exchange {
        Some(exchange) => Some(secure(&exchange.token_endpoint)?.to_string()),
        None => None,
    };
    let idp_type = if settings.provider == SignInProvider::Local {
        IdpType::Local
    } else {
        IdpType::Oidc
    };
    Some(AuthConfig {
        admin_console_url: settings.console_url.trim_end_matches('/').to_string(),
        idp_type,
        client_id: settings.client_ids.tui,
        discovery_url: Some(format!(
            "{}{DISCOVERY_SUFFIX}",
            issuer.as_str().trim_end_matches('/')
        )),
        tenant_id: None,
        scopes: settings.scopes,
        redirect_uri: DEFAULT_REDIRECT_URI.to_string(),
        token_exchange,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ellmgate_engine_api::enrollment::{SignInClientIds, SignInEdition, SignInTokenExchange};

    fn settings(provider: SignInProvider, issuer: &str) -> SignInSettings {
        SignInSettings {
            console_url: String::from("https://console.example.com/"),
            edition: SignInEdition::Community,
            provider,
            issuer: String::from(issuer),
            client_ids: SignInClientIds {
                desktop: String::from("ellmgate-desktop"),
                tui: String::from("ellmgate-tui"),
                vscode: String::from("ellmgate-vscode"),
            },
            scopes: vec![String::from("openid"), String::from("groups")],
            api_audience: String::from("ellmgate-gateway"),
            token_exchange: None,
        }
    }

    #[test]
    fn every_config_redirects_to_the_literal_ipv4_loopback_address() {
        assert_eq!(
            DEFAULT_REDIRECT_URI,
            "https://127.0.0.1:19284/auth/callback"
        );
        let local = from_settings(settings(
            SignInProvider::Local,
            "https://console.example.com",
        ));
        assert_eq!(
            local.map(|config| config.redirect_uri),
            Some(String::from(DEFAULT_REDIRECT_URI))
        );
    }

    #[test]
    fn local_sign_in_discovers_the_console_issuer_with_the_tui_client() {
        let config = from_settings(settings(
            SignInProvider::Local,
            "https://console.example.com",
        ));
        assert_eq!(
            config,
            Some(AuthConfig {
                admin_console_url: String::from("https://console.example.com"),
                idp_type: IdpType::Local,
                client_id: String::from("ellmgate-tui"),
                discovery_url: Some(String::from(
                    "https://console.example.com/.well-known/openid-configuration"
                )),
                tenant_id: None,
                scopes: vec![String::from("openid"), String::from("groups")],
                redirect_uri: String::from(DEFAULT_REDIRECT_URI),
                token_exchange: None,
            })
        );
    }

    #[test]
    fn google_workspace_carries_the_console_token_exchange() {
        let mut google = settings(SignInProvider::Google, "https://accounts.google.com");
        google.token_exchange = Some(SignInTokenExchange {
            token_endpoint: String::from("https://console.example.com/api/oidc/token"),
            subject_token_type: String::from("urn:ietf:params:oauth:token-type:id_token"),
        });
        let config = from_settings(google);
        assert_eq!(
            config.as_ref().map(|config| config.idp_type),
            Some(IdpType::Oidc)
        );
        assert_eq!(
            config.and_then(|config| config.token_exchange),
            Some(String::from("https://console.example.com/api/oidc/token"))
        );
    }

    #[test]
    fn insecure_issuers_and_exchange_endpoints_are_refused() {
        assert!(
            from_settings(settings(SignInProvider::Okta, "http://login.example.com")).is_none()
        );
        assert!(
            from_settings(settings(
                SignInProvider::Okta,
                "https://login.example.com/?x=1"
            ))
            .is_none()
        );
        let mut google = settings(SignInProvider::Google, "https://accounts.google.com");
        google.token_exchange = Some(SignInTokenExchange {
            token_endpoint: String::from("http://console.example.com/api/oidc/token"),
            subject_token_type: String::from("urn:ietf:params:oauth:token-type:id_token"),
        });
        assert!(from_settings(google).is_none());
    }
}
