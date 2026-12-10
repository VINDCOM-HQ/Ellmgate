use std::sync::OnceLock;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AuditRecord<'a> {
    pub event_id: u16,
    pub agent_type: &'a str,
    pub record: &'a str,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum AuditDestination {
    #[default]
    Console,
    Both,
    OsLog,
}

impl AuditDestination {
    #[must_use]
    pub const fn writes_os_log(self) -> bool {
        matches!(self, Self::Both | Self::OsLog)
    }

    #[must_use]
    pub const fn uploads_records(self) -> bool {
        matches!(self, Self::Both | Self::Console)
    }
}

pub trait AuditSinkHooks: Send + Sync {
    fn record(&self, record: &AuditRecord<'_>);

    fn destination(&self) -> AuditDestination {
        AuditDestination::Console
    }

    fn full_detail(&self) -> bool {
        false
    }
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
