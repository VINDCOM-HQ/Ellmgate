pub const MARKER_SCHEMA: u32 = 1;
#[cfg(windows)]
pub const MARKER_KEY_PATH: &str = "SOFTWARE\\Ellmgate\\Sandbox";
pub const MARKER_KEY_SDDL: &str = "D:PAI(A;CI;KA;;;SY)(A;CI;KA;;;BA)(A;CI;KR;;;BU)";

pub const VALUE_INSTALLED: &str = "FirewallInstalled";
pub const VALUE_SCHEMA: &str = "FirewallSchema";
pub const VALUE_GRANT_FILTER_CONTAINER: &str = "GrantAddedFilterContainer";
pub const VALUE_GRANT_LAYER_V4: &str = "GrantAddedConnectV4";
pub const VALUE_GRANT_LAYER_V6: &str = "GrantAddedConnectV6";

pub const EXIT_NOT_INSTALLED: i32 = 4;

pub const NOT_INSTALLED_MESSAGE: &str = "ellmgate-sandbox: network access is off for this command because the Ellmgate firewall component is not installed on this computer. An administrator must complete the installation by running \"ellmgate-sandbox.exe install-firewall\" from an elevated prompt.";

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq)]
pub struct GrantRecord {
    pub filter_container: bool,
    pub layer_v4: bool,
    pub layer_v6: bool,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct FirewallMarker {
    pub schema: u32,
    pub grants_added: GrantRecord,
}

fn flag(value: bool) -> u32 {
    u32::from(value)
}

impl FirewallMarker {
    pub fn current(grants_added: GrantRecord) -> Self {
        Self {
            schema: MARKER_SCHEMA,
            grants_added,
        }
    }

    pub fn to_values(self) -> Vec<(&'static str, u32)> {
        vec![
            (VALUE_INSTALLED, 1),
            (VALUE_SCHEMA, self.schema),
            (
                VALUE_GRANT_FILTER_CONTAINER,
                flag(self.grants_added.filter_container),
            ),
            (VALUE_GRANT_LAYER_V4, flag(self.grants_added.layer_v4)),
            (VALUE_GRANT_LAYER_V6, flag(self.grants_added.layer_v6)),
        ]
    }

    pub fn from_values<F>(lookup: F) -> Option<Self>
    where
        F: Fn(&str) -> Option<u32>,
    {
        if lookup(VALUE_INSTALLED) != Some(1) {
            return None;
        }
        let schema = lookup(VALUE_SCHEMA).filter(|schema| *schema > 0)?;
        let set = |name: &str| lookup(name) == Some(1);
        Some(Self {
            schema,
            grants_added: GrantRecord {
                filter_container: set(VALUE_GRANT_FILTER_CONTAINER),
                layer_v4: set(VALUE_GRANT_LAYER_V4),
                layer_v6: set(VALUE_GRANT_LAYER_V6),
            },
        })
    }

    pub fn is_current(self) -> bool {
        self.schema == MARKER_SCHEMA
    }
}

pub fn previous_grants(marker: Option<FirewallMarker>) -> GrantRecord {
    marker.map(|m| m.grants_added).unwrap_or_default()
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum NarrowingReadiness {
    Ready,
    NotInstalled,
}

pub fn narrowing_readiness(
    marker: Option<FirewallMarker>,
    sublayer_present: bool,
) -> NarrowingReadiness {
    match marker {
        Some(m) if m.is_current() && sublayer_present => NarrowingReadiness::Ready,
        _ => NarrowingReadiness::NotInstalled,
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StatusReport {
    pub lines: Vec<String>,
    pub exit_code: i32,
}

fn presence(value: bool) -> &'static str {
    if value {
        "present"
    } else {
        "missing"
    }
}

pub fn status_report(
    marker: Option<FirewallMarker>,
    provider_present: bool,
    sublayer_present: bool,
) -> StatusReport {
    let readiness = narrowing_readiness(marker, sublayer_present);
    let marker_line = match marker {
        Some(m) if m.is_current() => format!("marker: present (schema {})", m.schema),
        Some(m) => format!(
            "marker: outdated (schema {}, expected {MARKER_SCHEMA})",
            m.schema
        ),
        None => "marker: missing".to_string(),
    };
    let ready = readiness == NarrowingReadiness::Ready && provider_present;
    let mut lines = vec![
        marker_line,
        format!("provider: {}", presence(provider_present)),
        format!("sublayer: {}", presence(sublayer_present)),
        format!("ready: {}", if ready { "yes" } else { "no" }),
    ];
    if !ready {
        lines.push(
            "action: an administrator must run \"ellmgate-sandbox.exe install-firewall\" from an elevated prompt"
                .to_string(),
        );
    }
    StatusReport {
        lines,
        exit_code: if ready { 0 } else { EXIT_NOT_INSTALLED },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn lookup_from(values: Vec<(&'static str, u32)>) -> impl Fn(&str) -> Option<u32> {
        let map: HashMap<String, u32> = values
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect();
        move |name: &str| map.get(name).copied()
    }

    fn all_grants() -> GrantRecord {
        GrantRecord {
            filter_container: true,
            layer_v4: true,
            layer_v6: false,
        }
    }

    #[test]
    fn marker_round_trips_through_values() {
        let marker = FirewallMarker::current(all_grants());
        let parsed = FirewallMarker::from_values(lookup_from(marker.to_values()));
        assert_eq!(parsed, Some(marker));
    }

    #[test]
    fn missing_or_cleared_install_flag_means_no_marker() {
        assert_eq!(FirewallMarker::from_values(|_| None), None);
        let cleared = lookup_from(vec![(VALUE_INSTALLED, 0), (VALUE_SCHEMA, 1)]);
        assert_eq!(FirewallMarker::from_values(cleared), None);
    }

    #[test]
    fn a_marker_without_a_schema_is_rejected() {
        let values = lookup_from(vec![(VALUE_INSTALLED, 1)]);
        assert_eq!(FirewallMarker::from_values(values), None);
        let zero = lookup_from(vec![(VALUE_INSTALLED, 1), (VALUE_SCHEMA, 0)]);
        assert_eq!(FirewallMarker::from_values(zero), None);
    }

    #[test]
    fn grant_flags_other_than_one_read_as_not_added() {
        let values = lookup_from(vec![
            (VALUE_INSTALLED, 1),
            (VALUE_SCHEMA, 1),
            (VALUE_GRANT_FILTER_CONTAINER, 7),
        ]);
        let marker = FirewallMarker::from_values(values);
        assert_eq!(marker.map(|m| m.grants_added), Some(GrantRecord::default()));
    }

    #[test]
    fn readiness_requires_both_marker_and_sublayer() {
        let marker = Some(FirewallMarker::current(GrantRecord::default()));
        assert_eq!(narrowing_readiness(marker, true), NarrowingReadiness::Ready);
        assert_eq!(
            narrowing_readiness(marker, false),
            NarrowingReadiness::NotInstalled
        );
        assert_eq!(
            narrowing_readiness(None, true),
            NarrowingReadiness::NotInstalled
        );
        assert_eq!(
            narrowing_readiness(None, false),
            NarrowingReadiness::NotInstalled
        );
    }

    #[test]
    fn an_outdated_schema_is_not_ready() {
        let old = Some(FirewallMarker {
            schema: MARKER_SCHEMA + 1,
            grants_added: GrantRecord::default(),
        });
        assert_eq!(
            narrowing_readiness(old, true),
            NarrowingReadiness::NotInstalled
        );
    }

    #[test]
    fn previous_grants_default_to_none_recorded() {
        assert_eq!(previous_grants(None), GrantRecord::default());
        let marker = FirewallMarker::current(all_grants());
        assert_eq!(previous_grants(Some(marker)), all_grants());
    }

    #[test]
    fn status_is_ready_only_when_everything_is_present() {
        let marker = Some(FirewallMarker::current(GrantRecord::default()));
        let ready = status_report(marker, true, true);
        assert_eq!(ready.exit_code, 0);
        assert!(ready.lines.iter().any(|l| l == "ready: yes"));
        assert!(!ready.lines.iter().any(|l| l.starts_with("action:")));

        let missing = status_report(None, true, true);
        assert_eq!(missing.exit_code, EXIT_NOT_INSTALLED);
        assert!(missing.lines.iter().any(|l| l == "marker: missing"));
        assert!(missing.lines.iter().any(|l| l.contains("install-firewall")));

        let no_provider = status_report(marker, false, true);
        assert_eq!(no_provider.exit_code, EXIT_NOT_INSTALLED);
    }

    #[test]
    fn marker_key_is_read_only_for_users() {
        assert!(MARKER_KEY_SDDL.starts_with("D:P"));
        assert!(MARKER_KEY_SDDL.contains("(A;CI;KR;;;BU)"));
        assert!(!MARKER_KEY_SDDL.contains("KA;;;BU"));
        assert!(!MARKER_KEY_SDDL.contains("KW;;;BU"));
    }

    #[test]
    fn the_not_installed_message_names_the_admin_step() {
        assert!(NOT_INSTALLED_MESSAGE.contains("administrator"));
        assert!(NOT_INSTALLED_MESSAGE.contains("install-firewall"));
        assert!(!NOT_INSTALLED_MESSAGE.contains('\u{2014}'));
        assert!(!NOT_INSTALLED_MESSAGE.contains('\u{2013}'));
    }
}
