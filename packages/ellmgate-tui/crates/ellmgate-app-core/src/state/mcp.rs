use super::*;
use crate::mcp::authorisation::{McpAuthorizationRefusal, launch_notice, refusal_notice};
use crate::mcp::revocation::{
    McpRevocationRefusal, revocation_refusal_notice, revoke_confirmation, revoked_notice,
};
use crate::mcp::{McpPanel, McpState, McpStation};

impl AppState {
    pub(crate) fn open_mcp_panel(&mut self) -> Option<Effect> {
        let inventory = self
            .mcp
            .clone()
            .unwrap_or_else(crate::mcp::McpInventory::unreachable);
        self.overlay = Some(Overlay::Mcp(McpPanel::new(inventory)));
        self.mcp_panel_poll = McpInventoryPoll::default();
        Some(Effect::LoadMcpInventory)
    }

    pub(crate) fn announce_mcp_plane_change(&mut self, next: &crate::mcp::McpInventory) {
        let Some(previous) = self.mcp.as_ref().map(|inventory| inventory.plane) else {
            return;
        };
        if previous == next.plane {
            return;
        }
        match next.banner() {
            Some(banner) => {
                self.toast(format!("mcp: {}", next.plane.label()));
                self.notify(banner.text);
            }
            None => {
                if previous != crate::mcp::McpPlane::Fresh {
                    self.toast("mcp policy refreshed");
                }
            }
        }
    }

    pub fn mcp_station(&self) -> Option<McpStation> {
        self.mcp.as_ref().and_then(|inventory| inventory.station())
    }

    pub fn mcp_summary(&self) -> String {
        match &self.mcp {
            Some(inventory) => inventory.summary(),
            None => String::from("not loaded"),
        }
    }

    pub(crate) fn mcp_key(&mut self, key: &ratatui::crossterm::event::KeyEvent) -> Option<Effect> {
        let code = super::pickers::picker_nav_code(key);
        match code {
            KeyCode::Esc | KeyCode::Char('q') => {
                self.overlay = None;
                None
            }
            KeyCode::Down | KeyCode::Char('j') => {
                self.with_mcp_panel(McpPanel::move_down);
                None
            }
            KeyCode::Up | KeyCode::Char('k') => {
                self.with_mcp_panel(McpPanel::move_up);
                None
            }
            KeyCode::Char('t') => {
                self.with_mcp_panel(McpPanel::toggle_expanded);
                None
            }
            KeyCode::Char('r') => {
                self.toast("refreshing mcp policy");
                Some(Effect::LoadMcpInventory)
            }
            KeyCode::Char('a') => self.mcp_authorise(),
            KeyCode::Char('x') => self.mcp_confirm_revocation(),
            KeyCode::Enter | KeyCode::Char(' ') => self.mcp_toggle_selected(),
            _ => None,
        }
    }

    fn with_mcp_panel(&mut self, apply: impl FnOnce(&mut McpPanel)) {
        if let Some(Overlay::Mcp(panel)) = self.overlay.as_mut() {
            apply(panel);
        }
    }

    fn mcp_selection(&self) -> Option<(String, McpState)> {
        match self.overlay.as_ref() {
            Some(Overlay::Mcp(panel)) => Some((panel.selected_name()?, panel.selected_state()?)),
            _ => None,
        }
    }

    fn mcp_toggle_selected(&mut self) -> Option<Effect> {
        let (name, state) = self.mcp_selection()?;
        match state {
            McpState::NeedsAuth => self.mcp_authorise(),
            McpState::Ready
            | McpState::Withheld
            | McpState::Stale
            | McpState::Unavailable
            | McpState::Unreachable => {
                self.toast(format!("{name}: {}", state.action_hint()));
                None
            }
        }
    }

    fn mcp_authorise(&mut self) -> Option<Effect> {
        let (name, state) = self.mcp_selection()?;
        if !state.is_authorisable() {
            self.toast(format!("{name} does not need authorisation"));
            return None;
        }
        self.toast(format!("asking the engine to sign you in to {name}"));
        Some(Effect::McpAuthorize { name })
    }

    fn mcp_confirm_revocation(&mut self) -> Option<Effect> {
        let (name, state) = self.mcp_selection()?;
        if !state.is_revocable() {
            self.toast(match state {
                McpState::NeedsAuth => {
                    format!("{name}: no stored sign-in to revoke \u{b7} press a to sign in")
                }
                _ => format!("{name}: {}", state.action_hint()),
            });
            return None;
        }
        self.overlay = Some(Overlay::Confirm(ConfirmState {
            title: format!("revoke your sign-in for {name}"),
            body: revoke_confirmation(&name),
            selected_yes: false,
            action: ConfirmAction::RevokeMcpCredential { name },
        }));
        None
    }

    pub(crate) fn revoke_mcp_credential(&mut self, name: String) -> Option<Effect> {
        let inventory = self
            .mcp
            .clone()
            .unwrap_or_else(crate::mcp::McpInventory::unreachable);
        let mut panel = McpPanel::new(inventory);
        panel.select(&name);
        self.overlay = Some(Overlay::Mcp(panel));
        self.mcp_panel_poll = McpInventoryPoll::default();
        self.toast(format!("revoking your stored sign-in for {name}"));
        Some(Effect::McpRevokeCredential { name })
    }

    pub(crate) fn mcp_credential_revoked(
        &mut self,
        server_name: &str,
        nothing_stored: bool,
    ) -> Option<Effect> {
        self.toast(if nothing_stored {
            format!("{server_name}: no stored sign-in was held")
        } else {
            format!("{server_name}: stored sign-in revoked")
        });
        self.notify(revoked_notice(server_name, nothing_stored));
        if self
            .mcp_watch
            .as_ref()
            .is_some_and(|watch| watch.server_name == server_name)
        {
            self.mcp_watch = None;
        }
        Some(Effect::LoadMcpInventory)
    }

    pub(crate) fn mcp_revocation_refused(
        &mut self,
        server_name: &str,
        refusal: McpRevocationRefusal,
    ) {
        self.toast(format!("{server_name}: {}", refusal.summary()));
        self.notify(revocation_refusal_notice(server_name, refusal));
    }

    pub(crate) fn mcp_launch_opened(&mut self, server_name: String, expires_in_ms: u64) {
        self.toast(format!(
            "{server_name}: sign-in opened in your browser \u{b7} the link works once"
        ));
        self.notify(launch_notice(&server_name, expires_in_ms));
        self.mcp_watch = Some(McpAuthorizationWatch::new(server_name, expires_in_ms));
    }

    pub(crate) fn mcp_launch_refused(
        &mut self,
        server_name: &str,
        refusal: McpAuthorizationRefusal,
    ) {
        self.toast(format!("{server_name}: {}", refusal.summary()));
        self.notify(refusal_notice(server_name, refusal));
    }

    pub(crate) fn note_return_from_browser(&mut self) {
        if let Some(watch) = self.mcp_watch.as_mut()
            && watch.accepts_a_refresh()
        {
            watch.poll.refresh_due = true;
        }
    }

    pub(crate) fn due_mcp_refresh(&mut self) -> Option<Effect> {
        if let Some(watch) = self.mcp_watch.as_mut() {
            if !watch.poll.is_due() {
                return None;
            }
            watch.note_load_issued();
            return Some(Effect::LoadMcpInventory);
        }
        if self.mcp_panel_needs_watching() {
            if !self.mcp_panel_poll.is_due() {
                return None;
            }
            self.mcp_panel_poll.note_load_issued();
            return Some(Effect::LoadMcpInventory);
        }
        if !self.mcp_alarm_needs_clearing() || !self.mcp_background_poll.is_due() {
            return None;
        }
        self.mcp_background_poll.note_load_issued();
        Some(Effect::LoadMcpInventory)
    }

    fn mcp_alarm_needs_clearing(&self) -> bool {
        self.mcp.as_ref().is_some_and(|inventory| {
            inventory.awaits_the_gateway() && inventory.station().is_some()
        })
    }

    fn mcp_panel_needs_watching(&self) -> bool {
        matches!(self.overlay, Some(Overlay::Mcp(_)))
            && self
                .mcp
                .as_ref()
                .is_some_and(crate::mcp::McpInventory::awaits_the_gateway)
    }

    pub(crate) fn tick_mcp_watch(&mut self) {
        self.mcp_panel_poll.advance();
        self.mcp_background_poll.advance();
        let Some(watch) = self.mcp_watch.as_mut() else {
            return;
        };
        watch.advance();
        if !watch.has_lapsed() {
            return;
        }
        let name = watch.server_name.clone();
        let sign_in_completed = watch.sign_in_completed;
        self.mcp_watch = None;
        if sign_in_completed {
            self.toast(format!("{name}: signed in, but not offered yet"));
            self.notify(format!(
                "{name}: you are signed in, but the gateway is still not offering this server's tools. Press r in the MCP panel to check again."
            ));
            return;
        }
        self.toast(format!("{name}: the sign-in link has expired"));
        self.notify(format!(
            "{name}: the sign-in link has expired. Press a in the MCP panel for a fresh one."
        ));
    }

    pub(crate) fn settle_mcp_watch(&mut self, inventory: &crate::mcp::McpInventory) {
        self.mcp_panel_poll.note_inventory_seen();
        self.mcp_background_poll.note_inventory_seen();
        let Some(watch) = self.mcp_watch.as_mut() else {
            return;
        };
        watch.note_inventory_seen();
        let name = watch.server_name.clone();
        let state = inventory.state_of(&name);
        if matches!(state, Some(McpState::Unavailable)) {
            watch.note_sign_in_completed();
        }
        match state {
            Some(McpState::Ready) => {
                self.mcp_watch = None;
                self.toast(format!("{name} is authorised"));
            }
            Some(McpState::Withheld) => self.mcp_watch = None,
            None
            | Some(McpState::NeedsAuth)
            | Some(McpState::Stale)
            | Some(McpState::Unreachable)
            | Some(McpState::Unavailable) => (),
        }
    }
}

#[cfg(test)]
mod tests;
