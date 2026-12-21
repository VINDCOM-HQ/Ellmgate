use std::ops::Deref;
use std::sync::Arc;

use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::admin::ValidatedIntegrationKey;
use crate::auth::AuthedUser;
use crate::ids::{TenantId, UserId};

const ALLOWED_CLIENT_TYPES: [&str; 4] = ["tui", "desktop", "vscode", "webui"];
const ENGINE_CLIENT_TYPES: [&str; 3] = ["tui", "desktop", "vscode"];
pub const WEBUI_CLIENT_TYPE: &str = "webui";

#[must_use]
pub fn allowlisted_client_type(raw: &str) -> Option<&'static str> {
    let candidate = raw.trim();
    ALLOWED_CLIENT_TYPES
        .iter()
        .find(|allowed| candidate.eq_ignore_ascii_case(allowed))
        .copied()
}

#[must_use]
pub fn client_type_from_client_header(raw: &str) -> Option<&'static str> {
    let product = raw.split(';').next()?;
    let (component, version) = product.split_once('/')?;
    if version.trim().is_empty() {
        return None;
    }
    allowlisted_client_type(component)
}

pub const USAGE_SOURCE_EVALUATION: &str = "evaluation";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AuthMethod {
    Oidc,
    IntegrationKey,
    Service,
    ConsoleAssertion,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServicePrincipalKind {
    Evaluations,
}

impl ServicePrincipalKind {
    #[must_use]
    pub fn label(self) -> &'static str {
        match self {
            Self::Evaluations => "service:evaluations",
        }
    }

    #[must_use]
    pub fn usage_source(self) -> &'static str {
        match self {
            Self::Evaluations => USAGE_SOURCE_EVALUATION,
        }
    }
}

#[derive(Clone, Debug)]
pub struct AuthContext {
    user: AuthedUser,
    auth_method: AuthMethod,
    integration_key_id: Option<Uuid>,
    integration_agent_id: Option<Uuid>,
    acting_role_ids: Arc<[Uuid]>,
    integration_label: Option<Arc<str>>,
    allowed_model_ids: Arc<[String]>,
    rate_limit_rpm: Option<u32>,
    integration_ip_allowlist: Arc<[String]>,
    integration_mcp_server_names: Arc<[String]>,
    integration_allows_client_declared_tools: bool,
    client_execution_rules: crate::admin::ClientExecutionRules,
    integration_digest: Option<secrecy::SecretString>,
    plants_canary_tokens: bool,
    client_type: Option<&'static str>,
    service_kind: Option<ServicePrincipalKind>,
}

impl AuthContext {
    #[must_use]
    pub fn auth_method(&self) -> AuthMethod {
        self.auth_method
    }

    #[must_use]
    pub fn is_integration(&self) -> bool {
        self.auth_method == AuthMethod::IntegrationKey
    }

    #[must_use]
    pub fn is_service(&self) -> bool {
        self.auth_method == AuthMethod::Service
    }

    #[must_use]
    pub fn is_console_assertion(&self) -> bool {
        self.auth_method == AuthMethod::ConsoleAssertion
    }

    #[must_use]
    pub fn service_kind(&self) -> Option<ServicePrincipalKind> {
        self.service_kind
    }

    #[must_use]
    pub fn usage_source(&self) -> Option<&'static str> {
        self.service_kind.map(ServicePrincipalKind::usage_source)
    }

    #[must_use]
    pub fn integration_key_id(&self) -> Option<Uuid> {
        self.integration_key_id
    }

    #[must_use]
    pub fn integration_agent_id(&self) -> Option<Uuid> {
        self.integration_agent_id
    }

    #[must_use]
    pub fn acting_role_ids(&self) -> &[Uuid] {
        &self.acting_role_ids
    }

    #[must_use]
    pub fn allowed_model_ids(&self) -> &[String] {
        &self.allowed_model_ids
    }

    #[must_use]
    pub fn integration_rate_limit_rpm(&self) -> Option<u32> {
        self.rate_limit_rpm
    }

    #[must_use]
    pub fn integration_mcp_server_names(&self) -> &[String] {
        &self.integration_mcp_server_names
    }

    #[must_use]
    pub fn integration_allows_client_declared_tools(&self) -> bool {
        self.integration_allows_client_declared_tools
    }

    #[must_use]
    pub fn client_execution_rules(&self) -> &crate::admin::ClientExecutionRules {
        &self.client_execution_rules
    }

    #[must_use]
    pub fn with_integration_digest(mut self, digest: String) -> Self {
        self.integration_digest = Some(digest.into());
        self
    }

    #[must_use]
    pub fn integration_digest(&self) -> Option<&secrecy::SecretString> {
        self.integration_digest.as_ref()
    }

    #[must_use]
    pub fn plants_canary_tokens(&self) -> bool {
        self.plants_canary_tokens
    }

    #[must_use]
    pub fn integration_ip_allowlist(&self) -> &[String] {
        &self.integration_ip_allowlist
    }

    #[must_use]
    pub fn integration_label(&self) -> Option<&str> {
        self.integration_label.as_deref()
    }

    #[must_use]
    pub fn client_type(&self) -> Option<&'static str> {
        self.client_type
    }

    #[must_use]
    pub fn claims_engine_client(&self) -> bool {
        self.client_type
            .is_some_and(|client| ENGINE_CLIENT_TYPES.contains(&client))
    }

    #[must_use]
    pub fn with_client_type(self, raw: Option<&str>) -> Self {
        Self {
            client_type: raw.and_then(allowlisted_client_type),
            ..self
        }
    }

    #[must_use]
    pub fn actor_email(&self) -> Option<&str> {
        self.integration_label
            .as_deref()
            .or_else(|| self.user.email())
            .or_else(|| self.service_kind.map(ServicePrincipalKind::label))
    }

    pub fn oidc(user: AuthedUser) -> Self {
        Self {
            user,
            auth_method: AuthMethod::Oidc,
            integration_key_id: None,
            integration_agent_id: None,
            acting_role_ids: Arc::from([]),
            integration_label: None,
            allowed_model_ids: Arc::from([]),
            rate_limit_rpm: None,
            integration_ip_allowlist: Arc::from([]),
            integration_mcp_server_names: Arc::from([]),
            integration_allows_client_declared_tools: false,
            client_execution_rules: Default::default(),
            integration_digest: None,
            plants_canary_tokens: true,
            client_type: None,
            service_kind: None,
        }
    }

    pub fn integration(user: AuthedUser, validated: ValidatedIntegrationKey) -> Self {
        Self {
            user,
            auth_method: AuthMethod::IntegrationKey,
            integration_key_id: Some(validated.key_id),
            integration_agent_id: validated.agent_registration_id,
            acting_role_ids: validated.role_ids,
            integration_label: Some(Arc::from(validated.label)),
            allowed_model_ids: validated.allowed_model_ids,
            rate_limit_rpm: validated.rate_limit_rpm,
            integration_ip_allowlist: validated.ip_allowlist,
            integration_mcp_server_names: validated.mcp_server_names,
            integration_allows_client_declared_tools: validated.allow_client_declared_tools,
            client_execution_rules: validated.client_execution_rules,
            integration_digest: None,
            plants_canary_tokens: validated.plant_canary_tokens,
            client_type: None,
            service_kind: None,
        }
    }

    pub fn service(tenant: TenantId, user: UserId, kind: ServicePrincipalKind) -> Self {
        Self {
            auth_method: AuthMethod::Service,
            service_kind: Some(kind),
            ..Self::oidc(AuthedUser::from_service(tenant, user))
        }
    }

    pub fn console_assertion(user: AuthedUser) -> Self {
        Self {
            auth_method: AuthMethod::ConsoleAssertion,
            ..Self::oidc(user)
        }
    }

    #[cfg(any(test, feature = "testing"))]
    pub fn for_test(tenant: TenantId, user: UserId) -> Self {
        Self::oidc(AuthedUser::for_test(tenant, user))
    }
}

impl Deref for AuthContext {
    type Target = AuthedUser;

    fn deref(&self) -> &Self::Target {
        &self.user
    }
}

pub fn hash_integration_token(token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod client_type_tests {
    use super::*;

    #[test]
    fn only_the_four_app_types_are_accepted() {
        for (raw, expected) in [
            ("tui", Some("tui")),
            ("Desktop", Some("desktop")),
            (" vscode ", Some("vscode")),
            ("WEBUI", Some("webui")),
            ("integration", None),
            ("console_assistant", None),
            ("", None),
            ("tui; drop", None),
        ] {
            assert_eq!(allowlisted_client_type(raw), expected, "{raw:?}");
        }
    }

    #[test]
    fn the_client_type_is_the_component_of_the_client_header() {
        for (raw, expected) in [
            ("tui/1.4.0; api=1; rev=2", Some("tui")),
            ("desktop/1.4.0; api=1; rev=2", Some("desktop")),
            ("vscode/1.4.0", Some("vscode")),
            ("webui/1.4.0; api=1; rev=2", Some("webui")),
            ("engine/1.4.0; api=1; rev=2", None),
            ("console/1.4.0; api=1; rev=2", None),
            ("bot/1.4.0; api=1; rev=2", None),
            ("tui", None),
            ("tui/; api=1", None),
            ("", None),
        ] {
            assert_eq!(client_type_from_client_header(raw), expected, "{raw:?}");
        }
    }

    #[test]
    fn the_context_carries_only_an_allowlisted_type() {
        let base =
            AuthContext::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()));
        assert_eq!(base.client_type(), None);
        assert_eq!(
            base.clone().with_client_type(Some("desktop")).client_type(),
            Some("desktop")
        );
        assert_eq!(
            base.clone().with_client_type(Some("evil")).client_type(),
            None
        );
        assert_eq!(base.with_client_type(None).client_type(), None);
    }

    #[test]
    fn only_the_tui_desktop_and_vscode_claim_to_be_an_engine_client() {
        let base =
            AuthContext::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()));
        for (raw, engine) in [
            (Some("tui"), true),
            (Some("desktop"), true),
            (Some("vscode"), true),
            (Some(WEBUI_CLIENT_TYPE), false),
            (None, false),
        ] {
            assert_eq!(
                base.clone().with_client_type(raw).claims_engine_client(),
                engine,
                "{raw:?}"
            );
        }
    }
}

#[cfg(test)]
mod service_principal_tests {
    use super::*;

    #[test]
    fn the_evaluations_principal_is_a_service_context_with_the_evaluation_usage_source() {
        let tenant = TenantId::new(Uuid::new_v4());
        let user = UserId::new(Uuid::new_v4());
        let context = AuthContext::service(tenant, user, ServicePrincipalKind::Evaluations);
        assert_eq!(context.auth_method(), AuthMethod::Service);
        assert!(context.is_service());
        assert!(!context.is_integration());
        assert_eq!(context.tenant(), tenant);
        assert_eq!(context.user(), user);
        assert_eq!(context.usage_source(), Some(USAGE_SOURCE_EVALUATION));
        assert_eq!(context.actor_email(), Some("service:evaluations"));
        assert!(context.groups().is_empty());
        assert_eq!(context.client_type(), None);
    }

    #[test]
    fn a_console_assertion_context_acts_as_the_asserted_user_and_is_no_service() {
        let tenant = TenantId::new(Uuid::new_v4());
        let user = UserId::new(Uuid::new_v4());
        let context = AuthContext::console_assertion(AuthedUser::for_test(tenant, user));
        assert_eq!(context.auth_method(), AuthMethod::ConsoleAssertion);
        assert!(context.is_console_assertion());
        assert!(!context.is_service());
        assert!(!context.is_integration());
        assert_eq!(context.tenant(), tenant);
        assert_eq!(context.user(), user);
        assert_eq!(context.usage_source(), None);
        assert!(context.plants_canary_tokens());
        assert!(!AuthContext::for_test(tenant, user).is_console_assertion());
    }

    #[test]
    fn interactive_contexts_carry_no_usage_source() {
        let context =
            AuthContext::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()));
        assert_eq!(context.usage_source(), None);
        assert!(!context.is_service());
    }
}
