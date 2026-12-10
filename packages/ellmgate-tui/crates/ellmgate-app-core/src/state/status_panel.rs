use super::*;

pub const ENGINE_ROW_PREFIX: &str = "engine";

fn row(label: &str, detail: impl Into<String>) -> (String, String, String) {
    (String::new(), label.to_string(), detail.into())
}

impl AppState {
    pub(crate) fn status_rows(
        &self,
        loaded: Vec<(String, String, String)>,
    ) -> Vec<(String, String, String)> {
        let (engine, others): (Vec<_>, Vec<_>) = loaded
            .into_iter()
            .partition(|(_, label, _)| label.starts_with(ENGINE_ROW_PREFIX));
        let mut rows = engine;
        rows.extend(self.local_status_rows());
        rows.extend(others);
        rows
    }

    fn local_status_rows(&self) -> Vec<(String, String, String)> {
        let console = self
            .auth_config
            .as_ref()
            .map(|config| config.admin_console_url.clone())
            .filter(|url| !url.is_empty())
            .unwrap_or_else(|| String::from("not configured"));
        let provider = match self.auth_config.as_ref().map(|config| config.idp_type) {
            Some(IdpType::Oidc) => "single sign-on",
            Some(IdpType::Local) => "Ellmgate account",
            None => "not resolved",
        };
        let signed_in = if self.auth_state.is_authenticated() {
            format!("{provider} · signed in")
        } else {
            format!("{provider} · signed out")
        };
        let configuration = match &self.config_state {
            ConfigState::Ready => String::from("applied"),
            ConfigState::Provisioning => String::from("fetching from the admin console"),
            ConfigState::LicenseBlocked { .. } => String::from("licence blocked"),
            ConfigState::NoModels { .. } => String::from("no models assigned"),
            ConfigState::Failed { reason, .. } => format!("failed ({reason})"),
            ConfigState::EngineUpdateRequired => String::from("needs a newer version of Ellmgate"),
        };
        vec![
            row("admin console", console),
            row("sign-in", signed_in),
            row("configuration", configuration),
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn labels(rows: &[(String, String, String)]) -> Vec<String> {
        rows.iter().map(|(_, label, _)| label.clone()).collect()
    }

    #[test]
    fn status_lists_engine_rows_then_console_sign_in_and_configuration_then_mcp() {
        let app = AppState::new();
        let loaded = vec![
            row("mcp files", "offered"),
            row("engine version", "0.1.0"),
            row("engine health", "healthy"),
        ];
        let rows = app.status_rows(loaded);
        assert_eq!(
            labels(&rows),
            vec![
                "engine version",
                "engine health",
                "admin console",
                "sign-in",
                "configuration",
                "mcp files",
            ]
        );
        assert_eq!(rows[2].2, "not configured");
        assert!(rows[3].2.starts_with("not resolved · signed"));
    }

    #[test]
    fn a_loaded_status_list_opens_with_the_local_rows() {
        let mut app = AppState::new();
        app.apply(AppEvent::ListLoaded(ListKind::Status, Vec::new()));
        let Some(Overlay::List { picker, .. }) = &app.overlay else {
            panic!("status opens even when the engine sent nothing");
        };
        assert!(
            picker
                .items
                .iter()
                .any(|item| item.label == "admin console")
        );
    }
}
