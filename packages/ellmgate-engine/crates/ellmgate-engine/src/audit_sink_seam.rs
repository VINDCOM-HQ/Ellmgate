use std::sync::OnceLock;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AuditRecord<'a> {
    pub event_id: u16,
    pub agent_type: &'a str,
    pub record: &'a str,
}

pub trait AuditSinkHooks: Send + Sync {
    fn record(&self, record: &AuditRecord<'_>);
}

pub struct CommunityAuditSinkHooks;

impl AuditSinkHooks for CommunityAuditSinkHooks {
    fn record(&self, _record: &AuditRecord<'_>) {}
}

static COMMUNITY: CommunityAuditSinkHooks = CommunityAuditSinkHooks;
static HOOKS: OnceLock<&'static dyn AuditSinkHooks> = OnceLock::new();

pub fn install(hooks: &'static dyn AuditSinkHooks) -> bool {
    HOOKS.set(hooks).is_ok()
}

pub fn hooks() -> &'static dyn AuditSinkHooks {
    HOOKS.get().copied().unwrap_or(&COMMUNITY)
}
