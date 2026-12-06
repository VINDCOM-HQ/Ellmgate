use serde::Deserialize;
use serde_json::Value;

pub(crate) fn credential_url(scheme: &str, user: &str, password: &str, location: &str) -> String {
    [scheme, "://", user, ":", password, "@", location].concat()
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct CredentialUrlParts {
    scheme: String,
    #[serde(default)]
    user: String,
    password: String,
    host: String,
    port: Option<u16>,
    #[serde(default)]
    path: String,
}

impl CredentialUrlParts {
    pub(crate) fn url(&self) -> String {
        let location = match self.port {
            Some(port) => format!("{}:{port}{}", self.host, self.path),
            None => format!("{}{}", self.host, self.path),
        };
        credential_url(&self.scheme, &self.user, &self.password, &location)
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct CredentialUrlReference {
    #[serde(rename = "credentialUrl")]
    credential_url: CredentialUrlParts,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub(crate) enum FixtureUrl {
    Literal(String),
    Credential(CredentialUrlReference),
}

impl FixtureUrl {
    pub(crate) fn resolve(&self) -> String {
        match self {
            Self::Literal(text) => text.clone(),
            Self::Credential(reference) => reference.credential_url.url(),
        }
    }
}

pub(crate) fn materialise_credential_urls(value: Value) -> Value {
    match value {
        Value::Object(map) => {
            match serde_json::from_value::<CredentialUrlReference>(Value::Object(map.clone())) {
                Ok(reference) => Value::String(reference.credential_url.url()),
                Err(_) => Value::Object(
                    map.into_iter()
                        .map(|(key, entry)| (key, materialise_credential_urls(entry)))
                        .collect(),
                ),
            }
        }
        Value::Array(items) => {
            Value::Array(items.into_iter().map(materialise_credential_urls).collect())
        }
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn credential_url_places_every_part_where_a_parser_finds_it() {
        let parsed = url::Url::parse(&credential_url(
            "https",
            "alice",
            "pw-9",
            "idp.example:8443/cb",
        ))
        .expect("built url parses");
        assert_eq!(parsed.scheme(), "https");
        assert_eq!(parsed.username(), "alice");
        assert_eq!(parsed.password(), Some("pw-9"));
        assert_eq!(parsed.host_str(), Some("idp.example"));
        assert_eq!(parsed.port(), Some(8443));
        assert_eq!(parsed.path(), "/cb");
    }

    #[test]
    fn a_literal_fixture_url_passes_through_and_a_reference_is_built_from_its_parts() {
        let literal: FixtureUrl =
            serde_json::from_value(json!("https://console.example.com")).expect("literal");
        assert_eq!(literal.resolve(), "https://console.example.com");
        let reference: FixtureUrl = serde_json::from_value(json!({
            "credentialUrl": { "scheme": "http", "user": "svc", "password": "pw-9", "host": "proxy", "port": 3128 }
        }))
        .expect("reference");
        assert_eq!(
            reference.resolve(),
            credential_url("http", "svc", "pw-9", "proxy:3128")
        );
    }

    #[test]
    fn a_reference_with_an_unknown_part_is_refused() {
        let refused = serde_json::from_value::<CredentialUrlReference>(json!({
            "credentialUrl": { "scheme": "http", "password": "p", "host": "h", "extra": 1 }
        }));
        assert!(refused.is_err());
    }

    #[test]
    fn materialise_replaces_every_nested_reference_and_keeps_other_values() {
        let parts = json!({ "scheme": "https", "user": "admin", "password": "pw-9", "host": "console.example.com" });
        let built = credential_url("https", "admin", "pw-9", "console.example.com");
        let value = json!({
            "consoleUrl": { "credentialUrl": parts },
            "list": [{ "credentialUrl": parts }, 1, null],
            "flag": true
        });
        assert_eq!(
            materialise_credential_urls(value),
            json!({ "consoleUrl": built, "list": [built, 1, null], "flag": true })
        );
    }
}
