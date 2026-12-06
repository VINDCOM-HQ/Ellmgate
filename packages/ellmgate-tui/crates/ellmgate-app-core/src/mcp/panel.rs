use std::collections::BTreeSet;

use super::{McpGate, McpInventory, McpSeverity, McpState, McpTone};

const UNATTRIBUTED_NOTE: &str = "tools with no listed server";
const AUTHORISE_HINT: &str = "enter or a: sign in through your browser \u{b7} the link works once";
const REVOKE_HINT: &str = "x deletes your sign-in for every client";

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum McpRow {
    Banner {
        text: String,
        tone: McpTone,
    },
    Server {
        name: String,
        state: McpState,
        measure: String,
        detail: Option<String>,
        expanded: bool,
        selected: bool,
    },
    Tool {
        name: String,
        severity: McpSeverity,
        gate: McpGate,
    },
    Hint(String),
    Note(String),
    Blank,
}

pub struct McpPanel {
    inventory: McpInventory,
    expanded: BTreeSet<String>,
    selected: usize,
}

impl McpPanel {
    pub fn new(inventory: McpInventory) -> Self {
        Self {
            inventory,
            expanded: BTreeSet::new(),
            selected: 0,
        }
    }

    pub fn inventory(&self) -> &McpInventory {
        &self.inventory
    }

    pub fn selected_name(&self) -> Option<String> {
        self.inventory
            .servers
            .get(self.selected)
            .map(|server| server.name.clone())
    }

    pub fn selected_state(&self) -> Option<McpState> {
        self.inventory
            .servers
            .get(self.selected)
            .map(|server| self.inventory.effective_state(server))
    }

    pub fn select(&mut self, name: &str) {
        if let Some(index) = self
            .inventory
            .servers
            .iter()
            .position(|server| server.name == name)
        {
            self.selected = index;
        }
    }

    pub fn move_down(&mut self) {
        let last = self.inventory.servers.len().saturating_sub(1);
        self.selected = self.selected.saturating_add(1).min(last);
    }

    pub fn move_up(&mut self) {
        self.selected = self.selected.saturating_sub(1);
    }

    pub fn toggle_expanded(&mut self) {
        let Some(name) = self.selected_name() else {
            return;
        };
        if !self.expanded.remove(&name) {
            self.expanded.insert(name);
        }
    }

    pub fn replace(&mut self, inventory: McpInventory) {
        let previous = self.selected_name();
        self.inventory = inventory;
        self.selected = 0;
        if let Some(name) = previous {
            self.select(&name);
        }
        let live: BTreeSet<String> = self
            .inventory
            .servers
            .iter()
            .map(|server| server.name.clone())
            .collect();
        self.expanded.retain(|name| live.contains(name));
    }

    pub fn selected_row(&self) -> usize {
        let mut index = 0usize;
        for (position, row) in self.rows().iter().enumerate() {
            if let McpRow::Server { selected: true, .. } = row {
                index = position;
                break;
            }
        }
        index
    }

    pub fn scroll(&self, height: usize) -> usize {
        if height == 0 {
            return 0;
        }
        let rows = self.rows().len();
        if rows <= height {
            return 0;
        }
        let selected = self.selected_row();
        let last_start = rows.saturating_sub(height);
        selected.saturating_sub(height / 2).min(last_start)
    }

    pub fn rows(&self) -> Vec<McpRow> {
        let mut rows = Vec::new();
        if let Some(banner) = self.inventory.banner() {
            rows.push(McpRow::Banner {
                text: banner.text,
                tone: banner.tone,
            });
            rows.push(McpRow::Blank);
        }
        for (index, server) in self.inventory.servers.iter().enumerate() {
            let state = self.inventory.effective_state(server);
            let expanded = self.expanded.contains(&server.name);
            rows.push(McpRow::Server {
                name: server.name.clone(),
                state,
                measure: server.measure(),
                detail: server.detail.clone(),
                expanded,
                selected: index == self.selected,
            });
            if state.is_authorisable() {
                rows.push(McpRow::Hint(String::from(AUTHORISE_HINT)));
            }
            if state.is_revocable() {
                rows.push(McpRow::Hint(String::from(REVOKE_HINT)));
            }
            if !expanded {
                continue;
            }
            let tools = self.inventory.tools_for(&server.name);
            for tool in &tools {
                rows.push(McpRow::Tool {
                    name: tool.short_name().to_string(),
                    severity: tool.severity,
                    gate: tool.gate,
                });
            }
        }
        let orphans = self.inventory.unattributed_tools();
        if !orphans.is_empty() {
            rows.push(McpRow::Blank);
            rows.push(McpRow::Note(String::from(UNATTRIBUTED_NOTE)));
            for tool in orphans {
                rows.push(McpRow::Tool {
                    name: tool.wire_name.clone(),
                    severity: tool.severity,
                    gate: tool.gate,
                });
            }
        }
        rows
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn inventory(stale: bool) -> McpInventory {
        crate::test_support::mcp_inventory(&json!({
            "generation": 1,
            "policyVersion": "mcp-grant-v1",
            "governanceMode": "enforce",
            "maxAgeSeconds": 300,
            "ageMs": if stale { 420_000 } else { 42 },
            "stale": stale,
            "loaded": true,
            "servers": [
                { "serverName": "context7", "status": "disabled", "toolCount": 1, "gateRequirement": "human_gate" },
                { "serverName": "github", "status": "connected", "toolCount": 2, "gateRequirement": "none" },
                { "serverName": "jira", "status": "needs_authorization", "toolCount": 0 }
            ],
            "tools": [
                { "wireName": "github__search", "serverName": "github", "severity": "read", "gateRequirement": "none" },
                { "wireName": "github__delete_repo", "serverName": "github", "severity": "destructive", "gateRequirement": "none" },
                { "wireName": "context7__resolve", "serverName": "context7", "severity": "read", "gateRequirement": "human_gate" }
            ],
            "serversPendingAuthorization": [
                { "serverName": "jira", "credentialMode": "per_user_oauth", "reason": "user_authorization_required" }
            ]
        }))
    }

    fn server_names(panel: &McpPanel) -> Vec<String> {
        panel
            .rows()
            .into_iter()
            .filter_map(|row| match row {
                McpRow::Server { name, .. } => Some(name),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn the_panel_lists_every_server_in_a_stable_order_with_none_selected_by_default_beyond_the_first()
     {
        let panel = McpPanel::new(inventory(false));
        assert_eq!(server_names(&panel), vec!["context7", "github", "jira"]);
        assert_eq!(panel.selected_name().as_deref(), Some("context7"));
    }

    #[test]
    fn a_server_the_gateway_cannot_offer_gets_a_row_with_its_reason_and_no_sign_in_hint() {
        let excluded = crate::test_support::mcp_inventory(&json!({
            "generation": 1,
            "maxAgeSeconds": 300,
            "ageMs": 5,
            "stale": false,
            "servers": [
                {
                    "serverName": "github",
                    "status": "connected",
                    "toolCount": 1
                }
            ],
            "tools": [
                { "wireName": "github__search", "serverName": "github", "severity": "read", "gateRequirement": "none" }
            ],
            "serversPendingAuthorization": [
                {
                    "serverName": "jira",
                    "credentialMode": "tenant_shared",
                    "reason": "excluded_by_governance"
                }
            ],
            "loaded": true
        }));
        let mut panel = McpPanel::new(excluded);
        panel.select("jira");
        let rows = panel.rows();

        let row = rows
            .iter()
            .find_map(|row| match row {
                McpRow::Server {
                    name,
                    state,
                    detail,
                    ..
                } if name == "jira" => Some((*state, detail.clone())),
                _ => None,
            })
            .expect("a configured server must have a row even when it cannot be used");
        assert_eq!(row.0, McpState::Unavailable);
        assert!(
            row.1.is_some_and(|detail| detail.contains("policy")),
            "the row must say why"
        );
        assert!(
            !rows
                .iter()
                .any(|row| matches!(row, McpRow::Hint(text) if text == AUTHORISE_HINT)),
            "a sign-in hint here would offer an action that cannot work"
        );
        assert_eq!(server_names(&panel), vec!["github", "jira"]);
    }

    #[test]
    fn a_collapsed_panel_shows_no_tool_rows_and_an_expanded_one_shows_them_with_severity() {
        let mut panel = McpPanel::new(inventory(false));
        assert!(
            !panel
                .rows()
                .iter()
                .any(|row| matches!(row, McpRow::Tool { .. }))
        );
        panel.select("github");
        panel.toggle_expanded();
        let tools: Vec<(String, McpSeverity)> = panel
            .rows()
            .into_iter()
            .filter_map(|row| match row {
                McpRow::Tool { name, severity, .. } => Some((name, severity)),
                _ => None,
            })
            .collect();
        assert_eq!(
            tools,
            vec![
                (String::from("search"), McpSeverity::Read),
                (String::from("delete_repo"), McpSeverity::Destructive),
            ]
        );
    }

    #[test]
    fn a_stale_plane_puts_its_banner_above_every_server_row() {
        let panel = McpPanel::new(inventory(true));
        let rows = panel.rows();
        let banner = rows
            .iter()
            .position(|row| matches!(row, McpRow::Banner { .. }))
            .expect("a stale plane must banner");
        let first_server = rows
            .iter()
            .position(|row| matches!(row, McpRow::Server { .. }))
            .expect("servers are still listed while stale");
        assert!(banner < first_server);
    }

    #[test]
    fn a_fresh_plane_shows_no_banner() {
        let panel = McpPanel::new(inventory(false));
        assert!(
            !panel
                .rows()
                .iter()
                .any(|row| matches!(row, McpRow::Banner { .. }))
        );
    }

    fn hints_after(panel: &McpPanel, server_name: &str) -> Vec<String> {
        let rows = panel.rows();
        let mut hints = Vec::new();
        let mut seen = false;
        for row in rows {
            match row {
                McpRow::Server { name, .. } => {
                    if seen {
                        break;
                    }
                    seen = name == server_name;
                }
                McpRow::Hint(text) if seen => hints.push(text),
                _ => {}
            }
        }
        hints
    }

    #[test]
    fn a_server_that_needs_authorisation_carries_the_affordance_line() {
        let panel = McpPanel::new(inventory(false));
        let hints = hints_after(&panel, "jira");
        assert_eq!(hints.len(), 1, "{hints:?}");
        let hint = &hints[0];
        assert_eq!(hint, AUTHORISE_HINT);
        assert!(hint.contains('a'), "{hint}");
        assert!(
            hint.to_lowercase().contains("sign in") || hint.to_lowercase().contains("sign-in"),
            "{hint}"
        );
        assert!(
            !hint.to_lowercase().contains("console"),
            "a standard user cannot log into the admin console: {hint}"
        );
    }

    #[test]
    fn revoking_is_offered_as_an_account_action_on_a_connected_server() {
        let panel = McpPanel::new(inventory(false));
        let hints = hints_after(&panel, "github");
        assert_eq!(hints.len(), 1, "{hints:?}");
        let hint = &hints[0];
        assert_eq!(hint, REVOKE_HINT);
        let lower = hint.to_lowercase();
        assert!(
            lower.contains("x deletes") && lower.contains("every client"),
            "revoking must read as an account action, not a local one: {hint}"
        );
        assert_ne!(
            AUTHORISE_HINT, REVOKE_HINT,
            "the two affordances must never collapse onto one line"
        );
    }

    #[test]
    fn a_server_awaiting_authorisation_is_never_offered_a_revoke_it_has_nothing_to_revoke() {
        let panel = McpPanel::new(inventory(false));
        assert!(!hints_after(&panel, "jira").contains(&String::from(REVOKE_HINT)));
        assert!(McpState::Ready.is_revocable());
        assert!(McpState::Withheld.is_revocable());
        assert!(!McpState::NeedsAuth.is_revocable());
        assert!(!McpState::Stale.is_revocable());
        assert!(!McpState::Unreachable.is_revocable());
    }

    #[test]
    fn navigation_stays_inside_the_server_list() {
        let mut panel = McpPanel::new(inventory(false));
        panel.move_up();
        assert_eq!(panel.selected_name().as_deref(), Some("context7"));
        panel.move_down();
        panel.move_down();
        panel.move_down();
        assert_eq!(panel.selected_name().as_deref(), Some("jira"));
    }

    #[test]
    fn navigation_on_an_empty_panel_never_panics() {
        let mut panel = McpPanel::new(McpInventory::unreachable());
        panel.move_down();
        panel.move_up();
        panel.toggle_expanded();
        assert!(panel.selected_name().is_none());
        assert!(
            panel
                .rows()
                .iter()
                .any(|row| matches!(row, McpRow::Banner { .. }))
        );
    }

    #[test]
    fn refreshing_the_inventory_keeps_the_selection_and_the_expansion() {
        let mut panel = McpPanel::new(inventory(false));
        panel.select("github");
        panel.toggle_expanded();
        panel.replace(inventory(false));
        assert_eq!(panel.selected_name().as_deref(), Some("github"));
        assert!(
            panel
                .rows()
                .iter()
                .any(|row| matches!(row, McpRow::Tool { .. }))
        );
    }

    #[test]
    fn a_server_row_reports_its_effective_state_and_its_measurement() {
        let panel = McpPanel::new(inventory(false));
        let rows = panel.rows();
        let jira = rows
            .iter()
            .find_map(|row| match row {
                McpRow::Server {
                    name,
                    state,
                    measure,
                    ..
                } if name == "jira" => Some((*state, measure.clone())),
                _ => None,
            })
            .expect("jira is listed");
        assert_eq!(jira.0, McpState::NeedsAuth);
        assert_eq!(jira.1, "no tools");
    }

    #[test]
    fn the_view_scrolls_to_keep_the_selected_server_visible() {
        let mut panel = McpPanel::new(inventory(false));
        assert_eq!(panel.scroll(40), 0, "a short list never scrolls");
        panel.select("jira");
        let height = 2usize;
        let scroll = panel.scroll(height);
        let selected = panel.selected_row();
        assert!(scroll <= selected, "{scroll} > {selected}");
        assert!(selected < scroll + height, "{selected} outside the window");
        assert!(scroll + height <= panel.rows().len());
        assert_eq!(panel.scroll(0), 0);
    }
}
