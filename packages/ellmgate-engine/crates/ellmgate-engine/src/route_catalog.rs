use axum::http::Method;

use crate::ids::IdKind;

use Activity::{Background, Read, UserAction};
use Expiry::{Locked, Open};
use StorageGuard::{Guarded, Unguarded};
use Tag::*;
use Verb::{Delete, Get, Patch, Post, Put};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Verb {
    Get,
    Post,
    Put,
    Patch,
    Delete,
}

impl Verb {
    pub(crate) fn of(method: &Method) -> Option<Self> {
        match *method {
            Method::GET => Some(Get),
            Method::POST => Some(Post),
            Method::PUT => Some(Put),
            Method::PATCH => Some(Patch),
            Method::DELETE => Some(Delete),
            _ => None,
        }
    }

    #[cfg(test)]
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Get => "GET",
            Post => "POST",
            Put => "PUT",
            Patch => "PATCH",
            Delete => "DELETE",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Tag {
    System,
    Events,
    Settings,
    Workspaces,
    Sessions,
    Messages,
    Turns,
    Approvals,
    Questions,
    Providers,
    McpServers,
    Tools,
    Memory,
    Terminals,
    ClientCommands,
    Provisioning,
    DeviceEnrollment,
    SignIn,
    SessionExports,
    Audit,
}

impl Tag {
    #[cfg(test)]
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            System => "System",
            Events => "Events",
            Settings => "Settings",
            Workspaces => "Workspaces",
            Sessions => "Sessions",
            Messages => "Messages",
            Turns => "Turns",
            Approvals => "Approvals",
            Questions => "Questions",
            Providers => "Providers",
            McpServers => "McpServers",
            Tools => "Tools",
            Memory => "Memory",
            Terminals => "Terminals",
            ClientCommands => "ClientCommands",
            Provisioning => "Provisioning",
            DeviceEnrollment => "DeviceEnrollment",
            SignIn => "SignIn",
            SessionExports => "SessionExports",
            Audit => "Audit",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Param {
    Id(IdKind),
    Opaque(&'static str),
}

impl Param {
    #[cfg(test)]
    pub(crate) const fn kind_name(self) -> &'static str {
        match self {
            Self::Id(kind) => kind.catalog_name(),
            Self::Opaque(name) => name,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Expiry {
    Locked,
    Open,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Activity {
    UserAction,
    Background,
    Read,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum StorageGuard {
    Guarded,
    Unguarded,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Contract {
    Public,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct RouteSpec {
    pub(crate) verb: Verb,
    pub(crate) path: &'static str,
    pub(crate) operation_id: &'static str,
    pub(crate) tag: Tag,
    pub(crate) id_params: &'static [(&'static str, Param)],
    pub(crate) expiry: Expiry,
    pub(crate) activity: Activity,
    pub(crate) storage: StorageGuard,
    pub(crate) needs_signed_in_session: bool,
    pub(crate) body_limit: Option<usize>,
    pub(crate) revoke_approvals_after: bool,
    pub(crate) contract: Contract,
    pub(crate) workspace_scoped: bool,
    pub(crate) bot_worker: bool,
    pub(crate) idempotent: bool,
}

struct Policy {
    expiry: Expiry,
    activity: Activity,
    storage: StorageGuard,
}

const fn policy(expiry: Expiry, activity: Activity, storage: StorageGuard) -> Policy {
    Policy {
        expiry,
        activity,
        storage,
    }
}

const fn route(
    verb: Verb,
    path: &'static str,
    operation_id: &'static str,
    tag: Tag,
    id_params: &'static [(&'static str, Param)],
    policy: Policy,
) -> RouteSpec {
    RouteSpec {
        verb,
        path,
        operation_id,
        tag,
        id_params,
        expiry: policy.expiry,
        activity: policy.activity,
        storage: policy.storage,
        needs_signed_in_session: false,
        body_limit: None,
        revoke_approvals_after: false,
        contract: Contract::Public,
        workspace_scoped: false,
        bot_worker: false,
        idempotent: false,
    }
}

impl RouteSpec {
    const fn workspace(self) -> Self {
        Self {
            workspace_scoped: true,
            ..self
        }
    }

    const fn bot_worker(self) -> Self {
        Self {
            bot_worker: true,
            ..self
        }
    }

    const fn signed_in(self) -> Self {
        Self {
            needs_signed_in_session: true,
            ..self
        }
    }

    const fn body_limit(self, bytes: usize) -> Self {
        Self {
            body_limit: Some(bytes),
            ..self
        }
    }

    const fn revokes_approvals(self) -> Self {
        Self {
            revoke_approvals_after: true,
            ..self
        }
    }

    const fn idempotent(self) -> Self {
        Self {
            idempotent: true,
            ..self
        }
    }
}

const OPEN_READ: Policy = policy(Open, Read, Unguarded);
const OPEN_BACKGROUND: Policy = policy(Open, Background, Unguarded);
const LOCKED_READ: Policy = policy(Locked, Read, Unguarded);
const LOCKED_ACTION: Policy = policy(Locked, UserAction, Unguarded);
const LOCKED_BACKGROUND: Policy = policy(Locked, Background, Unguarded);
const GUARDED_READ: Policy = policy(Locked, Read, Guarded);
const GUARDED_ACTION: Policy = policy(Locked, UserAction, Guarded);

const WORKSPACE: (&str, Param) = ("workspaceId", Param::Id(IdKind::Project));
const SESSION: (&str, Param) = ("sessionId", Param::Id(IdKind::Session));
const MESSAGE: (&str, Param) = ("messageId", Param::Id(IdKind::Message));
const BLOCK: (&str, Param) = ("blockId", Param::Id(IdKind::Part));
const CHECKPOINT: (&str, Param) = ("checkpointId", Param::Id(IdKind::Checkpoint));
const APPROVAL: (&str, Param) = ("approvalId", Param::Id(IdKind::Approval));
const QUESTION: (&str, Param) = ("questionId", Param::Id(IdKind::Question));
const TERMINAL: (&str, Param) = ("terminalId", Param::Id(IdKind::Pty));
const MEMORY: (&str, Param) = ("memoryId", Param::Id(IdKind::MemoryFact));
const LESSON: (&str, Param) = ("lessonId", Param::Opaque("lesson"));
const EXPORT: (&str, Param) = ("exportId", Param::Opaque("export"));
const MCP_SERVER: (&str, Param) = ("serverName", Param::Opaque("mcp_server"));
const FLOW: (&str, Param) = ("flowId", Param::Opaque("flow"));
const BACKGROUND_PROCESS: (&str, Param) = ("processId", Param::Opaque("background_process"));
const WORKTREE: (&str, Param) = ("worktreeName", Param::Id(IdKind::Worktree));

#[path = "route_catalog/table.rs"]
mod table;

pub(crate) use table::ROUTES;

fn segments(path: &str) -> Vec<&str> {
    path.trim_end_matches('/').split('/').collect()
}

fn matches(pattern: &str, path: &[&str]) -> bool {
    let pattern = segments(pattern);
    pattern.len() == path.len()
        && pattern
            .iter()
            .zip(path)
            .all(|(expected, actual)| match expected.strip_prefix(':') {
                Some(_) => !actual.is_empty(),
                None => expected == actual,
            })
}

fn parameter_positions(pattern: &str) -> Vec<bool> {
    segments(pattern)
        .iter()
        .map(|segment| segment.starts_with(':'))
        .collect()
}

pub(crate) fn pattern_for(path: &str) -> Option<&'static str> {
    let requested = segments(path);
    ROUTES
        .iter()
        .map(|spec| spec.path)
        .filter(|pattern| matches(pattern, &requested))
        .min_by_key(|pattern| parameter_positions(pattern))
}

pub(crate) fn find(method: &Method, path: &str) -> Option<&'static RouteSpec> {
    let verb = Verb::of(method)?;
    let pattern = pattern_for(path)?;
    ROUTES
        .iter()
        .find(|spec| spec.path == pattern && spec.verb == verb)
}

pub(crate) fn locked_when_expired(method: &Method, path: &str) -> bool {
    find(method, path).is_some_and(|spec| spec.expiry == Locked)
}

pub(crate) fn storage_guarded(method: &Method, path: &str) -> bool {
    find(method, path).is_some_and(|spec| spec.storage == Guarded)
}

pub(crate) fn is_user_action(method: &Method, path: &str) -> bool {
    find(method, path).is_some_and(|spec| spec.activity == UserAction)
}

pub(crate) fn needs_signed_in_session(method: &Method, path: &str) -> bool {
    find(method, path).is_some_and(|spec| spec.needs_signed_in_session)
}

pub(crate) fn bot_worker_operation(method: &Method, path: &str) -> Option<&'static str> {
    if path.split('/').skip(1).any(str::is_empty) {
        return None;
    }
    find(method, path)
        .filter(|spec| spec.bot_worker)
        .map(|spec| spec.operation_id)
}

pub(crate) fn bot_worker_operations() -> Vec<&'static str> {
    ROUTES
        .iter()
        .filter(|spec| spec.bot_worker)
        .map(|spec| spec.operation_id)
        .collect()
}

pub(crate) fn id_params(pattern: &str) -> Option<&'static [(&'static str, Param)]> {
    ROUTES
        .iter()
        .find(|spec| spec.path == pattern)
        .map(|spec| spec.id_params)
}

#[cfg(test)]
pub(crate) fn parameterised_routes() -> Vec<(&'static str, &'static [(&'static str, Param)])> {
    let mut seen: Vec<(&'static str, &'static [(&'static str, Param)])> = Vec::new();
    for spec in ROUTES.iter().filter(|spec| spec.path.contains(':')) {
        if !seen.iter().any(|(path, _)| *path == spec.path) {
            seen.push((spec.path, spec.id_params));
        }
    }
    seen
}

#[cfg(test)]
#[path = "route_catalog/export.rs"]
pub(crate) mod export;

#[cfg(test)]
#[path = "route_catalog_tests.rs"]
mod tests;
