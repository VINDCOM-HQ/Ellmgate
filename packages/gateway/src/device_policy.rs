use std::collections::HashSet;
use std::sync::Arc;

pub const MIN_ATTESTATION_MAX_AGE_HOURS: u32 = 1;
pub const MAX_ATTESTATION_MAX_AGE_HOURS: u32 = 168;
pub const MAX_EXEMPT_CLIENTS: usize = 16;
pub const MAX_CLIENT_ID_LEN: usize = 256;
const SECONDS_PER_HOUR: u64 = 3600;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum IssuerKind {
    Local,
    Enterprise,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum PolicyMode {
    #[default]
    Enforce,
    Report,
}

impl PolicyMode {
    pub const ALL: [Self; 2] = [Self::Enforce, Self::Report];

    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Enforce => "enforce",
            Self::Report => "report",
        }
    }

    #[must_use]
    pub const fn index(self) -> usize {
        self as usize
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ExemptClient {
    pub issuer: IssuerKind,
    pub client_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum DevicePolicyInvalid {
    #[error("the attestation window is out of range")]
    AttestationWindow,
    #[error("the exempt client list is invalid")]
    ExemptClients,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Required {
    attestation_max_age_hours: u32,
    exempt_clients: Arc<[ExemptClient]>,
    mode: PolicyMode,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct DevicePolicy {
    required: Option<Required>,
}

#[must_use]
pub fn client_id_well_formed(client_id: &str) -> bool {
    (1..=MAX_CLIENT_ID_LEN).contains(&client_id.len())
        && client_id.bytes().all(|byte| (0x21..=0x7e).contains(&byte))
}

fn exempt_clients_valid(clients: &[ExemptClient]) -> bool {
    let mut seen = HashSet::new();
    clients.len() <= MAX_EXEMPT_CLIENTS
        && clients
            .iter()
            .all(|client| client_id_well_formed(&client.client_id) && seen.insert(client))
}

impl DevicePolicy {
    #[must_use]
    pub fn off() -> Self {
        Self::default()
    }

    pub fn from_wire(
        attestation_max_age_hours: u32,
        exempt_clients: &[ExemptClient],
        mode: PolicyMode,
    ) -> Result<Self, DevicePolicyInvalid> {
        if !(MIN_ATTESTATION_MAX_AGE_HOURS..=MAX_ATTESTATION_MAX_AGE_HOURS)
            .contains(&attestation_max_age_hours)
        {
            return Err(DevicePolicyInvalid::AttestationWindow);
        }
        if !exempt_clients_valid(exempt_clients) {
            return Err(DevicePolicyInvalid::ExemptClients);
        }
        Ok(Self {
            required: Some(Required {
                attestation_max_age_hours,
                exempt_clients: exempt_clients.to_vec().into(),
                mode,
            }),
        })
    }

    #[must_use]
    pub fn is_required(&self) -> bool {
        self.mode() == Some(PolicyMode::Enforce)
    }

    #[must_use]
    pub fn mode(&self) -> Option<PolicyMode> {
        self.required.as_ref().map(|required| required.mode)
    }

    #[must_use]
    pub fn attestation_max_age_seconds(&self) -> Option<u64> {
        self.required
            .as_ref()
            .map(|required| u64::from(required.attestation_max_age_hours) * SECONDS_PER_HOUR)
    }

    #[must_use]
    pub fn exempts(&self, issuer: Option<IssuerKind>, client_id: Option<&str>) -> bool {
        match (&self.required, issuer, client_id) {
            (Some(required), Some(issuer), Some(client_id)) => required
                .exempt_clients
                .iter()
                .any(|exempt| exempt.issuer == issuer && exempt.client_id == client_id),
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn exempt(issuer: IssuerKind, client_id: &str) -> ExemptClient {
        ExemptClient {
            issuer,
            client_id: client_id.to_string(),
        }
    }

    #[test]
    fn the_default_policy_requires_nothing_and_exempts_nobody() {
        let policy = DevicePolicy::off();
        assert!(!policy.is_required());
        assert!(!policy.exempts(Some(IssuerKind::Local), Some("ellmgate-webui")));
        assert_eq!(policy.attestation_max_age_seconds(), None);
    }

    #[test]
    fn a_client_is_exempt_only_for_the_issuer_it_is_listed_under() -> Result<(), DevicePolicyInvalid>
    {
        let policy = DevicePolicy::from_wire(
            24,
            &[
                exempt(IssuerKind::Local, "ellmgate-webui"),
                exempt(IssuerKind::Enterprise, "webui-spa"),
            ],
            PolicyMode::Enforce,
        )?;
        assert!(policy.exempts(Some(IssuerKind::Local), Some("ellmgate-webui")));
        assert!(!policy.exempts(Some(IssuerKind::Enterprise), Some("ellmgate-webui")));
        assert!(policy.exempts(Some(IssuerKind::Enterprise), Some("webui-spa")));
        assert!(!policy.exempts(Some(IssuerKind::Local), Some("webui-spa")));
        assert!(!policy.exempts(None, Some("webui-spa")));
        assert!(!policy.exempts(Some(IssuerKind::Local), Some("ELLMGATE-WEBUI")));
        assert!(!policy.exempts(Some(IssuerKind::Local), None));
        assert_eq!(policy.attestation_max_age_seconds(), Some(24 * 3600));
        Ok(())
    }

    #[test]
    fn out_of_contract_policies_are_refused() {
        for mode in [PolicyMode::Enforce, PolicyMode::Report] {
            assert_eq!(
                DevicePolicy::from_wire(0, &[], mode),
                Err(DevicePolicyInvalid::AttestationWindow)
            );
            assert_eq!(
                DevicePolicy::from_wire(169, &[], mode),
                Err(DevicePolicyInvalid::AttestationWindow)
            );
            let duplicate = exempt(IssuerKind::Local, "a");
            assert_eq!(
                DevicePolicy::from_wire(24, &[duplicate.clone(), duplicate], mode),
                Err(DevicePolicyInvalid::ExemptClients)
            );
            assert!(
                DevicePolicy::from_wire(
                    24,
                    &[
                        exempt(IssuerKind::Local, "a"),
                        exempt(IssuerKind::Enterprise, "a")
                    ],
                    mode
                )
                .is_ok()
            );
        }
    }

    #[test]
    fn only_enforce_mode_is_required_and_report_mode_keeps_the_window_and_exemptions()
    -> Result<(), DevicePolicyInvalid> {
        let clients = [exempt(IssuerKind::Local, "ellmgate-webui")];
        let enforced = DevicePolicy::from_wire(12, &clients, PolicyMode::Enforce)?;
        assert!(enforced.is_required());
        assert_eq!(enforced.mode(), Some(PolicyMode::Enforce));
        let reported = DevicePolicy::from_wire(12, &clients, PolicyMode::Report)?;
        assert!(!reported.is_required());
        assert_eq!(reported.mode(), Some(PolicyMode::Report));
        assert_eq!(reported.attestation_max_age_seconds(), Some(12 * 3600));
        assert!(reported.exempts(Some(IssuerKind::Local), Some("ellmgate-webui")));
        assert_eq!(DevicePolicy::off().mode(), None);
        assert_eq!(PolicyMode::Enforce.label(), "enforce");
        assert_eq!(PolicyMode::Report.label(), "report");
        assert_eq!(PolicyMode::default(), PolicyMode::Enforce);
        Ok(())
    }
}
