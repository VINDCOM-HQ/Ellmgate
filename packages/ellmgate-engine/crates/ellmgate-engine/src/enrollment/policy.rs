use super::acl;
use super::console::AdminConsole;
use super::schema::policy::EnrollmentPolicy;
use crate::config_signature::PublicKey;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MachinePolicy {
    pub console_url: String,
    pub expected_deployment_id: Option<String>,
    pub pinned_keys: Vec<PublicKey>,
    pub allow_user_enrollment: bool,
    pub(crate) allow_user_unenroll: bool,
    pub(crate) proxy_url: Option<String>,
    pub(crate) proxy_bypass: Vec<String>,
    pub(crate) trusted_ca_certificates: Vec<String>,
}

impl MachinePolicy {
    pub(crate) fn applies_to(&self, console: &AdminConsole) -> bool {
        self.console_url == console.url()
    }
}

impl From<EnrollmentPolicy> for MachinePolicy {
    fn from(policy: EnrollmentPolicy) -> Self {
        Self {
            console_url: policy.console_url.as_ref().to_string(),
            expected_deployment_id: policy
                .expected_deployment_id
                .as_ref()
                .map(|id| id.as_ref().to_string()),
            pinned_keys: policy
                .pinned_keys
                .map(|keys| {
                    Vec::from(keys)
                        .into_iter()
                        .map(|key| PublicKey {
                            kid: key.kid.as_ref().to_string(),
                            public_key: key.public_key.as_ref().to_string(),
                        })
                        .collect()
                })
                .unwrap_or_default(),
            allow_user_enrollment: policy.allow_user_enrollment,
            allow_user_unenroll: policy.allow_user_unenroll,
            proxy_url: policy.proxy_url.map(String::from),
            proxy_bypass: policy.proxy_bypass.map(Vec::from).unwrap_or_default(),
            trusted_ca_certificates: policy
                .trusted_ca_certificates
                .map(Vec::from)
                .unwrap_or_default(),
        }
    }
}

pub(crate) fn parse_policy(bytes: &[u8]) -> Option<MachinePolicy> {
    serde_json::from_slice::<EnrollmentPolicy>(bytes)
        .ok()
        .map(MachinePolicy::from)
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
const POLICY_VALUES: [(&str, &str); 8] = [
    ("ConsoleUrl", "consoleUrl"),
    ("ExpectedDeploymentId", "expectedDeploymentId"),
    ("PinnedKeys", "pinnedKeys"),
    ("AllowUserEnrollment", "allowUserEnrollment"),
    ("AllowUserUnenroll", "allowUserUnenroll"),
    ("ProxyUrl", "proxyUrl"),
    ("ProxyBypass", "proxyBypass"),
    ("TrustedCaCertificates", "trustedCaCertificates"),
];

#[cfg(any(target_os = "windows", target_os = "macos"))]
pub(crate) fn policy_document(
    values: &ellmgate_local_storage::machine_trust::PolicyValues,
) -> Option<serde_json::Value> {
    use ellmgate_local_storage::machine_trust::PolicyValue;
    use serde_json::Value;

    let mut document = serde_json::Map::new();
    for (registry, field) in POLICY_VALUES {
        let Some(value) = values.get(registry) else {
            continue;
        };
        let json = match (field, value) {
            ("pinnedKeys" | "proxyBypass" | "trustedCaCertificates", PolicyValue::Text(text)) => {
                serde_json::from_str(text).ok()?
            }
            ("allowUserEnrollment" | "allowUserUnenroll", PolicyValue::Number(flag)) => {
                Value::Bool(*flag != 0)
            }
            ("consoleUrl" | "expectedDeploymentId" | "proxyUrl", PolicyValue::Text(text)) => {
                Value::String(text.clone())
            }
            _ => return None,
        };
        document.insert(field.to_string(), json);
    }
    Some(Value::Object(document))
}

#[derive(Debug)]
pub(crate) enum PolicyProblem {
    Acl(acl::Rejected),
    Malformed,
}

impl From<acl::Rejected> for PolicyProblem {
    fn from(rejected: acl::Rejected) -> Self {
        Self::Acl(rejected)
    }
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub enum PolicyInput {
    #[default]
    Absent,
    Usable(MachinePolicy),
    Rejected,
}

impl PolicyInput {
    pub(crate) fn usable(&self) -> Option<&MachinePolicy> {
        match self {
            Self::Usable(policy) => Some(policy),
            Self::Absent | Self::Rejected => None,
        }
    }
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn read_managed_values() -> Result<Option<MachinePolicy>, PolicyProblem> {
    let names = POLICY_VALUES.map(|(registry, _)| registry);
    let Some(values) = acl::read_policy_values(&names)? else {
        return Ok(None);
    };
    if values.is_empty() {
        return Ok(None);
    }
    policy_document(&values)
        .and_then(|document| serde_json::to_vec(&document).ok())
        .and_then(|bytes| parse_policy(&bytes))
        .map(Some)
        .ok_or(PolicyProblem::Malformed)
}

#[cfg(target_os = "windows")]
fn read_machine_policy() -> Result<Option<MachinePolicy>, PolicyProblem> {
    read_managed_values()
}

#[cfg(target_os = "macos")]
fn read_machine_policy() -> Result<Option<MachinePolicy>, PolicyProblem> {
    match read_managed_values()? {
        Some(policy) => Ok(Some(policy)),
        None => read_policy_file(),
    }
}

#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
fn read_machine_policy() -> Result<Option<MachinePolicy>, PolicyProblem> {
    read_policy_file()
}

#[cfg(not(target_os = "windows"))]
fn read_policy_file() -> Result<Option<MachinePolicy>, PolicyProblem> {
    let Some(bytes) = acl::read_machine_document(acl::MACHINE_POLICY_FILE)? else {
        return Ok(None);
    };
    parse_policy(&bytes)
        .map(Some)
        .ok_or(PolicyProblem::Malformed)
}

fn log_policy_rejection(reason: &'static str) {
    if acl::first_report(format!("policy:{reason}")) {
        tracing::warn!(
            event = "enrollment_policy",
            outcome = "rejected",
            reason,
            "the machine enrolment policy could not be used; user enrolment records and first-use trust are refused"
        );
    }
}

pub(crate) fn classify_policy(
    read: Result<Option<MachinePolicy>, PolicyProblem>,
    console: &AdminConsole,
) -> PolicyInput {
    match read {
        Ok(None) => PolicyInput::Absent,
        Ok(Some(policy)) if policy.applies_to(console) => PolicyInput::Usable(policy),
        Ok(Some(_)) => {
            log_policy_rejection("other_console");
            PolicyInput::Rejected
        }
        Err(PolicyProblem::Malformed) => {
            log_policy_rejection("malformed");
            PolicyInput::Rejected
        }
        Err(PolicyProblem::Acl(rejected)) => {
            acl::log_rejection("enrollment_policy", &rejected);
            PolicyInput::Rejected
        }
    }
}

pub fn load_machine_policy(console: &AdminConsole) -> PolicyInput {
    classify_policy(read_machine_policy(), console)
}

pub(crate) fn read_unscoped_machine_policy() -> Result<Option<MachinePolicy>, PolicyProblem> {
    read_machine_policy()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn key() -> serde_json::Value {
        let public_key = "A".repeat(43);
        json!({ "kid": crate::config_signature::derive_kid(&public_key), "publicKey": public_key })
    }

    #[test]
    fn a_policy_names_its_console_expected_deployment_and_pinned_keys() {
        let document = json!({
            "consoleUrl": "HTTPS://Console.Example.com:443/",
            "expectedDeploymentId": "11111111-1111-4111-8111-111111111111",
            "pinnedKeys": [key()],
            "allowUserEnrollment": false
        });
        let policy = parse_policy(document.to_string().as_bytes()).expect("policy");
        assert_eq!(policy.console_url, "https://console.example.com");
        assert_eq!(
            policy.expected_deployment_id.as_deref(),
            Some("11111111-1111-4111-8111-111111111111")
        );
        assert_eq!(policy.pinned_keys.len(), 1);
        assert!(!policy.allow_user_enrollment);
        assert!(policy.allow_user_unenroll);
        assert!(policy.applies_to(&AdminConsole::parse("https://console.example.com").expect("c")));
        assert!(!policy.applies_to(&AdminConsole::parse("https://other.example.com").expect("c")));
    }

    #[test]
    fn a_policy_that_is_present_but_unusable_is_restrictive_rather_than_absent() {
        let console = AdminConsole::parse("https://console.example.com").expect("console");
        assert_eq!(classify_policy(Ok(None), &console), PolicyInput::Absent);
        let policy =
            parse_policy(br#"{"consoleUrl":"https://console.example.com"}"#).expect("policy");
        assert_eq!(
            classify_policy(Ok(Some(policy.clone())), &console),
            PolicyInput::Usable(policy)
        );
        let other = parse_policy(br#"{"consoleUrl":"https://other.example.com"}"#).expect("policy");
        assert_eq!(
            classify_policy(Ok(Some(other)), &console),
            PolicyInput::Rejected
        );
        assert_eq!(
            classify_policy(Err(PolicyProblem::Malformed), &console),
            PolicyInput::Rejected
        );
        assert_eq!(
            classify_policy(
                Err(PolicyProblem::Acl(acl::Rejected::from_reason("writable"))),
                &console
            ),
            PolicyInput::Rejected
        );
    }

    #[test]
    fn a_policy_carrying_a_token_or_unknown_field_is_ignored() {
        for document in [
            json!({ "consoleUrl": "https://console.example.com", "token": "egt_a.b" }),
            json!({ "consoleUrl": "https://console.example.com", "expectedDeploymentId": null }),
            json!({ "consoleUrl": "https://admin@console.example.com" }),
        ] {
            assert_eq!(parse_policy(document.to_string().as_bytes()), None);
        }
        let minimal =
            parse_policy(br#"{"consoleUrl":"https://console.example.com"}"#).expect("minimal");
        assert!(minimal.allow_user_enrollment);
        assert!(minimal.pinned_keys.is_empty());
    }

    #[cfg(any(target_os = "windows", target_os = "macos"))]
    #[test]
    fn registry_values_map_onto_the_shared_policy_schema() {
        use ellmgate_local_storage::machine_trust::{PolicyValue, PolicyValues};
        let values = PolicyValues::from([
            (
                String::from("ConsoleUrl"),
                PolicyValue::Text(String::from("https://console.example.com")),
            ),
            (
                String::from("PinnedKeys"),
                PolicyValue::Text(json!([key()]).to_string()),
            ),
            (String::from("AllowUserEnrollment"), PolicyValue::Number(0)),
            (String::from("AllowUserUnenroll"), PolicyValue::Number(1)),
        ]);
        let document = policy_document(&values).expect("document");
        assert_eq!(document["allowUserEnrollment"], json!(false));
        assert_eq!(document["allowUserUnenroll"], json!(true));
        let policy = parse_policy(document.to_string().as_bytes()).expect("policy");
        assert_eq!(policy.pinned_keys.len(), 1);
        assert!(!policy.allow_user_enrollment);
        let wrong_type = PolicyValues::from([(String::from("ConsoleUrl"), PolicyValue::Number(1))]);
        assert_eq!(policy_document(&wrong_type), None);
    }

    #[cfg(any(target_os = "windows", target_os = "macos"))]
    #[test]
    fn registry_values_carry_the_first_contact_proxy_and_trusted_authorities() {
        use ellmgate_local_storage::machine_trust::{PolicyValue, PolicyValues};
        let pem = format!(
            "-----BEGIN CERTIFICATE-----{nl}{body}{nl}-----END CERTIFICATE-----{nl}",
            nl = char::from(10),
            body = "QUFBQQ=="
        );
        let values = PolicyValues::from([
            (
                String::from("ConsoleUrl"),
                PolicyValue::Text(String::from("https://console.example.com")),
            ),
            (
                String::from("ProxyUrl"),
                PolicyValue::Text(String::from("HTTP://Proxy.Corp:3128/")),
            ),
            (
                String::from("ProxyBypass"),
                PolicyValue::Text(json!(["*.corp.example", "10.0.0.0/8"]).to_string()),
            ),
            (
                String::from("TrustedCaCertificates"),
                PolicyValue::Text(json!([pem]).to_string()),
            ),
        ]);
        let document = policy_document(&values).expect("document");
        let policy = parse_policy(document.to_string().as_bytes()).expect("policy");
        assert_eq!(policy.proxy_url.as_deref(), Some("http://proxy.corp:3128"));
        assert_eq!(policy.proxy_bypass, vec!["corp.example", "10.0.0.0/8"]);
        assert_eq!(policy.trusted_ca_certificates, vec![pem]);
        let unparsable = PolicyValues::from([
            (
                String::from("ConsoleUrl"),
                PolicyValue::Text(String::from("https://console.example.com")),
            ),
            (
                String::from("ProxyBypass"),
                PolicyValue::Text(String::from("not json")),
            ),
        ]);
        assert_eq!(policy_document(&unparsable), None);
    }
}
