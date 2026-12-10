use ellmgate_engine_config::{
    BootstrapBodyV2, Issue, IssueCode, ManagedConfigV2, validate_bootstrap_body,
    validate_managed_config,
};
use serde_json::Value;

use crate::clock;
use crate::config_signature::{self, Failure, TrustAnchor, Typ};

#[derive(Debug)]
pub(crate) enum Rejected {
    EngineUpdateRequired,
    FormatUnsupported,
    Invalid(Vec<Issue>),
}

fn rejected(issues: Vec<Issue>) -> Rejected {
    if issues
        .iter()
        .any(|issue| issue.code == IssueCode::EngineUpdateRequired)
    {
        return Rejected::EngineUpdateRequired;
    }
    if issues
        .iter()
        .any(|issue| issue.code == IssueCode::ConfigFormatUnsupported)
    {
        Rejected::FormatUnsupported
    } else {
        Rejected::Invalid(issues)
    }
}

pub(crate) fn typed_bootstrap(data: &Value) -> Result<BootstrapBodyV2, Rejected> {
    validate_bootstrap_body(data).map_err(rejected)
}

pub(crate) fn typed_config(flat: &Value) -> Result<ManagedConfigV2, Rejected> {
    validate_managed_config(flat).map_err(rejected)
}

pub(crate) fn log_rejected(rejected: &Rejected) {
    match rejected {
        Rejected::EngineUpdateRequired => tracing::warn!(
            event = "managed_config",
            outcome = "refused",
            reason = "engine_update_required",
            "the organisation's managed config needs a newer engine"
        ),
        Rejected::FormatUnsupported => tracing::warn!(
            event = "managed_config",
            outcome = "refused",
            reason = "config_format_unsupported",
            "the admin console sent a managed config format this engine does not support"
        ),
        Rejected::Invalid(issues) => {
            for issue in issues.iter().take(MAX_LOGGED_ISSUES) {
                tracing::warn!(
                    event = "managed_config",
                    outcome = "refused",
                    reason = "invalid_config",
                    path = %issue.path,
                    code = issue.code.as_str(),
                    "the admin console sent a managed config this engine could not accept"
                );
            }
        }
    }
}

const MAX_LOGGED_ISSUES: usize = 20;

pub(crate) fn now_seconds() -> u64 {
    clock::now_ms() / 1000
}

pub(crate) fn signature_header(headers: &reqwest::header::HeaderMap) -> Option<String> {
    headers
        .get(config_signature::SIGNATURE_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

pub(crate) fn body_text(data: &Value, path: &[&str]) -> Option<String> {
    let mut value = data;
    for segment in path {
        value = value.get(*segment)?;
    }
    value.as_str().map(str::to_string)
}

pub(crate) struct BootstrapCheck<'a> {
    pub(crate) anchor: Option<&'a TrustAnchor>,
    pub(crate) expected_deployment: Option<&'a str>,
    pub(crate) allow_first_use: bool,
    pub(crate) header: Option<&'a str>,
    pub(crate) raw: &'a str,
    pub(crate) data: &'a Value,
    pub(crate) nonce: &'a str,
    pub(crate) now: u64,
}

pub(crate) fn check_bootstrap(
    check: BootstrapCheck<'_>,
) -> Result<config_signature::Verified, Failure> {
    let first_use_key = if check.anchor.is_none() && check.allow_first_use {
        config_signature::public_key_from_value(
            check
                .data
                .get("tenant")
                .and_then(|tenant| tenant.get("configSigningPublicKey")),
        )
    } else {
        None
    };
    let verified = config_signature::verify(&config_signature::VerifyInput {
        header: check.header,
        raw_body: check.raw,
        typ: Typ::Bootstrap,
        anchor: check.anchor,
        first_use_key: first_use_key.as_ref(),
        expected_nonce: Some(check.nonce),
        expected_user_id: None,
        expected_deployment: check.expected_deployment,
        now_seconds: check.now,
    })?;
    let envelope = &verified.envelope;
    if body_text(check.data, &["tenant", "id"]).as_deref() != Some(envelope.tenant_id.as_str()) {
        return Err(Failure::TenantMismatch);
    }
    let consistent = body_text(check.data, &["user", "id"]).as_deref()
        == Some(envelope.user_id.as_str())
        && body_text(check.data, &["config", "version"]).as_deref()
            == Some(envelope.version.as_str());
    if !consistent {
        return Err(Failure::BodyMismatch);
    }
    Ok(verified)
}

pub(crate) fn check_config(
    anchor: Option<&TrustAnchor>,
    header: Option<&str>,
    raw: &str,
    flat: &Value,
    nonce: &str,
    now: u64,
) -> Result<config_signature::Verified, Failure> {
    let anchor = anchor.ok_or(Failure::NoTrustAnchor)?;
    let user_id = anchor
        .user_id
        .as_deref()
        .ok_or(Failure::NoVerifiedIdentity)?;
    let verified = config_signature::verify(&config_signature::VerifyInput {
        header,
        raw_body: raw,
        typ: Typ::Config,
        anchor: Some(anchor),
        first_use_key: None,
        expected_nonce: Some(nonce),
        expected_user_id: Some(user_id),
        expected_deployment: None,
        now_seconds: now,
    })?;
    if body_text(flat, &["version"]).as_deref() != Some(verified.envelope.version.as_str()) {
        return Err(Failure::BodyMismatch);
    }
    Ok(verified)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    use crate::provision::test_support::{BOOTSTRAP_FIXTURE, MANAGED_CONFIG_FIXTURE};

    fn fixture(text: &str) -> Value {
        serde_json::from_str(text).unwrap()
    }

    #[test]
    fn a_v2_bootstrap_and_config_are_accepted() {
        assert!(typed_bootstrap(&fixture(BOOTSTRAP_FIXTURE)).is_ok());
        assert!(typed_config(&fixture(MANAGED_CONFIG_FIXTURE)).is_ok());
    }

    #[test]
    fn a_format_version_other_than_two_or_a_missing_one_is_unsupported() {
        for version in [json!(1), json!(3), json!("2"), Value::Null] {
            let mut config = fixture(MANAGED_CONFIG_FIXTURE);
            match &version {
                Value::Null => {
                    config.as_object_mut().unwrap().remove("formatVersion");
                }
                other => config["formatVersion"] = other.clone(),
            }
            assert!(
                matches!(typed_config(&config), Err(Rejected::FormatUnsupported)),
                "{version}"
            );
            let mut bootstrap = fixture(BOOTSTRAP_FIXTURE);
            bootstrap["config"] = config;
            assert!(
                matches!(
                    typed_bootstrap(&bootstrap),
                    Err(Rejected::FormatUnsupported)
                ),
                "{version}"
            );
        }
    }

    #[test]
    fn a_config_needing_a_newer_engine_contract_is_refused_before_anything_else() {
        for required in [json!(99), json!(0), json!("1"), Value::Null] {
            let mut config = fixture(MANAGED_CONFIG_FIXTURE);
            config["requiredEngineContract"] = required.clone();
            config["formatVersion"] = json!(3);
            config["futureKey"] = json!(true);
            assert!(
                matches!(typed_config(&config), Err(Rejected::EngineUpdateRequired)),
                "{required}"
            );
            let mut bootstrap = fixture(BOOTSTRAP_FIXTURE);
            bootstrap["config"] = config;
            assert!(
                matches!(
                    typed_bootstrap(&bootstrap),
                    Err(Rejected::EngineUpdateRequired)
                ),
                "{required}"
            );
        }
        let mut current = fixture(MANAGED_CONFIG_FIXTURE);
        current["requiredEngineContract"] = json!(ellmgate_engine_config::ENGINE_CONTRACT);
        assert!(typed_config(&current).is_ok());
    }

    #[test]
    fn an_old_shaped_body_is_refused_with_its_issues() {
        let mut config = fixture(MANAGED_CONFIG_FIXTURE);
        config["defaultAgent"] = json!("build");
        config["autoApprovePermissions"] = json!(["edit"]);
        let Err(Rejected::Invalid(issues)) = typed_config(&config) else {
            panic!("an old-shaped body must be refused");
        };
        let paths: Vec<&str> = issues.iter().map(|issue| issue.path.as_str()).collect();
        assert!(paths.contains(&"/defaultAgent"), "{paths:?}");
        assert!(paths.contains(&"/autoApprovePermissions"), "{paths:?}");
        assert!(
            issues
                .iter()
                .all(|issue| issue.code == IssueCode::RetiredKey)
        );
        let mut shapeless = fixture(MANAGED_CONFIG_FIXTURE);
        shapeless["personas"] = json!({});
        assert!(matches!(
            typed_config(&shapeless),
            Err(Rejected::Invalid(_))
        ));
    }

    const SIGNATURE_VECTORS: &str = include_str!(
        "../../../../../platform-core/src/security/config-signature-fixtures/vectors.json"
    );

    fn signature_vectors() -> Value {
        serde_json::from_str(SIGNATURE_VECTORS).unwrap()
    }

    fn vector_key(vectors: &Value, name: &str) -> config_signature::PublicKey {
        serde_json::from_value(vectors["keys"][name].clone()).unwrap()
    }

    fn bootstrap_with_body_key(vectors: &Value, name: &str) -> (String, Value) {
        let raw = vectors["bootstrapBody"].as_str().unwrap().to_string();
        let mut data: Value = serde_json::from_str(&raw).unwrap();
        data["tenant"]["configSigningPublicKey"] = vectors["keys"][name].clone();
        (raw, data)
    }

    #[test]
    fn bootstrap_trusts_the_body_key_only_before_anything_is_pinned() {
        let vectors = signature_vectors();
        let now = vectors["iat"].as_u64().unwrap() + 5;
        let nonce = vectors["nonce"].as_str().unwrap();
        let header = vectors["headers"]["bootstrap"].as_str().unwrap();
        let (raw, data) = bootstrap_with_body_key(&vectors, "k1");
        let check = |anchor, header| BootstrapCheck {
            anchor,
            expected_deployment: None,
            allow_first_use: true,
            header,
            raw: &raw,
            data: &data,
            nonce,
            now,
        };
        let verified = check_bootstrap(check(None, Some(header))).unwrap();
        assert!(verified.pinned_now);
        assert_eq!(
            verified.anchor.user_id.as_deref(),
            vectors["userId"].as_str()
        );

        let pinned = TrustAnchor::from_key(vector_key(&vectors, "k3"));
        assert!(check_bootstrap(check(Some(&pinned), Some(header))).is_err());
        assert!(check_bootstrap(check(None, None)).is_err());
        let refused = BootstrapCheck {
            allow_first_use: false,
            ..check(None, Some(header))
        };
        assert_eq!(check_bootstrap(refused).err(), Some(Failure::NoTrustAnchor));
    }

    #[test]
    fn bootstrap_rejects_a_body_that_disagrees_with_the_envelope() {
        let vectors = signature_vectors();
        let now = vectors["iat"].as_u64().unwrap() + 5;
        let nonce = vectors["nonce"].as_str().unwrap();
        let header = vectors["headers"]["bootstrap"].as_str().unwrap();
        let (raw, mut data) = bootstrap_with_body_key(&vectors, "k1");
        let anchor = TrustAnchor::from_key(vector_key(&vectors, "k1"));
        let mut foreign_tenant = data.clone();
        foreign_tenant["tenant"]["id"] = json!("99999999-9999-4999-8999-999999999999");
        let check = |data| BootstrapCheck {
            anchor: Some(&anchor),
            expected_deployment: None,
            allow_first_use: true,
            header: Some(header),
            raw: &raw,
            data,
            nonce,
            now,
        };
        assert_eq!(
            check_bootstrap(check(&foreign_tenant)).err(),
            Some(Failure::TenantMismatch)
        );
        data["user"]["id"] = json!("33333333-3333-4333-8333-333333333333");
        assert_eq!(
            check_bootstrap(check(&data)).err(),
            Some(Failure::BodyMismatch)
        );
    }

    #[test]
    fn config_refresh_requires_the_pinned_user_and_key() {
        let vectors = signature_vectors();
        let now = vectors["iat"].as_u64().unwrap() + 5;
        let nonce = vectors["nonce"].as_str().unwrap();
        let header = vectors["headers"]["config"].as_str().unwrap();
        let raw = vectors["configBody"].as_str().unwrap();
        let flat: Value = serde_json::from_str(raw).unwrap();
        let anchor = TrustAnchor {
            user_id: vectors["userId"].as_str().map(str::to_string),
            deployment_id: vectors["tenantId"].as_str().map(str::to_string),
            ..TrustAnchor::from_key(vector_key(&vectors, "k1"))
        };
        assert!(check_config(Some(&anchor), Some(header), raw, &flat, nonce, now).is_ok());

        let other_user = TrustAnchor {
            user_id: Some("33333333-3333-4333-8333-333333333333".into()),
            ..anchor.clone()
        };
        assert!(check_config(Some(&other_user), Some(header), raw, &flat, nonce, now).is_err());

        let no_user = TrustAnchor {
            user_id: None,
            ..anchor.clone()
        };
        assert_eq!(
            check_config(Some(&no_user), Some(header), raw, &flat, nonce, now).err(),
            Some(Failure::NoVerifiedIdentity)
        );
        assert!(check_config(None, Some(header), raw, &flat, nonce, now).is_err());

        let forged = vectors["headers"]["forged"].as_str().unwrap();
        assert!(check_config(Some(&anchor), Some(forged), raw, &flat, nonce, now).is_err());

        let rotated = vectors["headers"]["rotated"].as_str().unwrap();
        let followed = check_config(Some(&anchor), Some(rotated), raw, &flat, nonce, now).unwrap();
        assert_eq!(followed.anchor.keys, vec![vector_key(&vectors, "k2")]);
    }

    #[test]
    fn adding_or_changing_the_format_version_breaks_the_signature() {
        let vectors = signature_vectors();
        let now = vectors["iat"].as_u64().unwrap() + 5;
        let nonce = vectors["nonce"].as_str().unwrap();
        let header = vectors["headers"]["config"].as_str().unwrap();
        let raw = vectors["configBody"].as_str().unwrap();
        let anchor = TrustAnchor {
            user_id: vectors["userId"].as_str().map(str::to_string),
            deployment_id: vectors["tenantId"].as_str().map(str::to_string),
            ..TrustAnchor::from_key(vector_key(&vectors, "k1"))
        };
        for tampered in [
            raw.replacen('{', r#"{"formatVersion":2,"#, 1),
            raw.replacen('{', r#"{"formatVersion":1,"#, 1),
        ] {
            let flat: Value = serde_json::from_str(&tampered).unwrap();
            assert!(
                check_config(Some(&anchor), Some(header), &tampered, &flat, nonce, now).is_err(),
                "{tampered}"
            );
        }
    }
}
