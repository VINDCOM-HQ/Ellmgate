use crate::admin::{AdminClient, PersonaApp, PersonaInfo};
use crate::auth_context::AuthContext;
use crate::error::{ForbiddenReason, GatewayError, Result};
use crate::ids::TenantId;
use crate::language_policy::TurnLanguagePolicy;
use crate::providers::{ChatMessage, MessageRole};

use super::organisation_policy::policy_block;
use super::prepend_language_block;

#[derive(Debug, Clone, Copy)]
pub struct PersonaSelector<'a> {
    pub id: Option<uuid::Uuid>,
    pub name: Option<&'a str>,
    pub app: PersonaApp,
}

impl PersonaSelector<'_> {
    pub fn default_for(app: PersonaApp) -> Self {
        Self {
            id: None,
            name: None,
            app,
        }
    }
}

#[derive(Debug, Clone)]
pub struct SystemContext {
    pub messages: Vec<ChatMessage>,
    pub persona_label: String,
    pub language_policy: TurnLanguagePolicy,
    pub organisation_policy: Option<String>,
}

impl SystemContext {
    pub fn prepend_to(&self, messages: &mut Vec<ChatMessage>) {
        messages.splice(0..0, self.messages.iter().cloned());
    }
}

pub(crate) async fn resolve_persona(
    admin: &dyn AdminClient,
    tenant: TenantId,
    persona: PersonaSelector<'_>,
) -> Result<PersonaInfo> {
    let named = persona.name.map(str::trim).filter(|name| !name.is_empty());
    match (persona.id, named) {
        (Some(id), _) => admin.persona(tenant, id).await,
        (None, Some(name)) => admin.persona_by_name(tenant, name).await,
        (None, None) => admin.default_persona(tenant, persona.app).await,
    }
}

pub(crate) fn caller_persona_app(authed: &AuthContext) -> PersonaApp {
    PersonaApp::for_caller(authed.client_type(), authed.delegation().is_some())
}

pub(crate) async fn persona_name_for_caller(
    admin: &dyn AdminClient,
    authed: &AuthContext,
    named: Option<&str>,
) -> Result<String> {
    if let Some(name) = named.map(str::trim).filter(|name| !name.is_empty()) {
        return Ok(name.to_string());
    }
    let persona = admin
        .default_persona(authed.tenant(), caller_persona_app(authed))
        .await?;
    if !persona.enabled || persona.hidden {
        return Err(GatewayError::Forbidden(ForbiddenReason::Persona));
    }
    Ok(persona.name)
}

pub async fn assemble_system_context(
    admin: &dyn AdminClient,
    tenant: TenantId,
    persona: PersonaSelector<'_>,
) -> Result<SystemContext> {
    let resolved = resolve_persona(admin, tenant, persona).await;
    assemble_system_context_for(admin, tenant, persona, resolved).await
}

pub(crate) async fn assemble_system_context_for(
    admin: &dyn AdminClient,
    tenant: TenantId,
    persona: PersonaSelector<'_>,
    resolved: Result<PersonaInfo>,
) -> Result<SystemContext> {
    let instructions = admin.system_instructions(tenant).await?;
    let language_policy =
        crate::language_policy::for_turn(crate::language_policy::shared(), admin, tenant).await;
    let organisation_policy = policy_block(&instructions);
    let mut messages = Vec::new();
    prepend_language_block(&mut messages, language_policy.prompt_block.as_deref());

    let persona_info = resolved?;
    if !persona_info.enabled || persona_info.hidden {
        return Err(GatewayError::Forbidden(ForbiddenReason::Persona));
    }
    let persona_applied =
        !persona.app.client_renders_persona() && !persona_info.system_prompt.is_empty();
    tracing::debug!(
        event = "system_context",
        instruction_count = instructions.iter().filter(|text| !text.is_empty()).count(),
        instruction_bytes = instructions.iter().map(String::len).sum::<usize>(),
        language_block = language_policy
            .prompt_block
            .as_deref()
            .is_some_and(|block| !block.is_empty()),
        persona_applied,
        persona_app = persona.app.as_query(),
        "assembled the tenant system context for a turn"
    );
    let persona_label = persona
        .name
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map_or_else(|| persona_info.name.clone(), str::to_string);
    if persona_applied {
        messages.insert(
            0,
            ChatMessage::text(MessageRole::System, persona_info.system_prompt),
        );
    }

    Ok(SystemContext {
        messages,
        persona_label,
        language_policy,
        organisation_policy,
    })
}

#[cfg(test)]
#[path = "system_context_tests.rs"]
mod tests;
