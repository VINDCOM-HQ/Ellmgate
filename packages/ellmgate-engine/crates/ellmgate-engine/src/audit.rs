pub(crate) mod client;
pub(crate) mod console_compat;
pub(crate) mod drops;
pub(crate) mod fingerprint;
pub(crate) mod harness;
pub(crate) mod queue;
pub(crate) mod record;
pub(crate) mod routing;
pub(crate) mod seal;
mod send;
pub(crate) mod sink;

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use futures_util::future::BoxFuture;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::AppState;
use crate::audit_sink_seam::AuditDestination;
use ellmgate_engine_api::client_audit::ClientAuditKind;

use crate::device_api::audit_batch::{
    AuditActor, AuditAgentType, AuditBatch, AuditBatchEntry, AuditMachine, DeviceAuditEvent,
    MAX_BATCH_SIZE, RuleSource, ToolCallAction, ToolCallAuditEvent, ToolCallCategory,
    ToolCallDetails, ToolCallOutcome,
};
use crate::enrollment::console::{
    AdminConsole, ConsoleConsumer, InvalidAdminConsole, resolve_admin_console_for,
};

pub(crate) use drops::Drops;
pub(crate) use queue::{Entry, FileQueueStore, QueueState, QueueStore};
use send::HttpSender;
pub(crate) use send::classify_reply;

const DEFAULT_MAX_BUFFER: usize = 2_000;
const MAX_WAITING_EVENTS: usize = 200;
const DEFAULT_BATCH_SIZE: usize = MAX_BATCH_SIZE;
const MAX_BATCHES_PER_FLUSH: usize = 8;
const BASE_BACKOFF_SECS: u64 = 30;
const MAX_BACKOFF_SECS: u64 = 300;
const CONSOLE_RETRY_SECS: u64 = 60;
const ORPHAN_AFTER_MS: u64 = 3 * MAX_BACKOFF_SECS * 1_000;
const DEVICE_ID_DOMAIN: &[u8] = b"ellmgate-audit-device-v1";
const BATCH_KEY_DOMAIN: &[u8] = b"ellmgate-audit-batch-v1";
const MIN_RETRY_WAIT: Duration = Duration::from_secs(1);

pub(crate) const NIL_TENANT_ID: &str = "00000000-0000-0000-0000-000000000000";
const UNATTRIBUTED_ACTOR_ID: &str = "engine";
const UNATTRIBUTED_ACTOR_EMAIL: &str = "agent@ellmgate.invalid";
const UNATTRIBUTED_ACTOR_NAME: &str = "Ellmgate Engine";
pub(crate) const WITHHELD: &str = "redacted";
pub(crate) const RECORDING_KEY: &str = "auditRecording";

const EVENT_ID_ALLOWED: u64 = 2000;
const EVENT_ID_DENIED: u64 = 2001;
const EVENT_ID_ASK_APPROVED: u64 = 2002;
const EVENT_ID_ASK_REJECTED: u64 = 2003;
const EVENT_ID_EXECUTED: u64 = 2004;
const EVENT_ID_REPEATED_BLOCK: u64 = 2005;
const EVENT_ID_ELEVATED_REFUSED: u64 = 2006;
const EVENT_ID_ELEVATED_SESSION: u64 = 2007;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SendOutcome {
    Delivered,
    Retry(Option<Duration>),
    TokenExpired,
    Refused,
    Split,
    Rejected,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Reply {
    pub status: u16,
    pub body: String,
    pub retry_after: Option<Duration>,
}

pub(crate) trait BatchSender: Send + Sync {
    fn send(&self, key: String, body: String) -> BoxFuture<'_, Option<Reply>>;

    fn send_report(&self, _body: String) -> BoxFuture<'_, Option<Reply>> {
        Box::pin(async { None })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AuditIdentity {
    pub device_id: String,
    pub agent_type: String,
}

type IdentitySource = Box<dyn Fn() -> AuditIdentity + Send + Sync>;
type ClockSource = Box<dyn Fn() -> u64 + Send + Sync>;
type ConsoleContractSource = Box<dyn Fn() -> Option<u32> + Send + Sync>;

#[derive(Debug, Clone)]
pub(crate) struct MachineInfo {
    pub os_version: String,
    pub agent_version: String,
}

impl MachineInfo {
    pub(crate) fn resolve() -> Self {
        Self {
            os_version: format!("{} {}", std::env::consts::OS, std::env::consts::ARCH),
            agent_version: ellmgate_product_version::current().to_string(),
        }
    }
}

pub(crate) fn unattributed_actor() -> AuditActor {
    AuditActor {
        entra_object_id: UNATTRIBUTED_ACTOR_ID.to_string(),
        email: UNATTRIBUTED_ACTOR_EMAIL.to_string(),
        display_name: UNATTRIBUTED_ACTOR_NAME.to_string(),
        roles: Vec::new(),
    }
}

pub(crate) fn withheld_machine(machine: &MachineInfo, agent_type: AuditAgentType) -> AuditMachine {
    AuditMachine {
        hostname: WITHHELD.to_string(),
        os_version: machine.os_version.clone(),
        agent_version: machine.agent_version.clone(),
        agent_type,
    }
}

fn executed_outcome(action: ToolCallAction, properties: &Value) -> Option<ToolCallOutcome> {
    (action == ToolCallAction::Executed).then(|| {
        match properties.get("outcome").and_then(Value::as_str) {
            Some("error") => ToolCallOutcome::Error,
            Some("cancelled") => ToolCallOutcome::Cancelled,
            _ => ToolCallOutcome::Success,
        }
    })
}

pub(crate) fn map_bus_event(
    payload: &Value,
    machine: &MachineInfo,
    agent_type: &str,
) -> Option<ToolCallAuditEvent> {
    map_bus_event_keyed(
        payload,
        machine,
        agent_type,
        fingerprint::current_key().as_deref(),
    )
}

fn count_of(properties: &Value, key: &str) -> Option<u32> {
    properties
        .get(key)
        .and_then(Value::as_u64)
        .and_then(|value| u32::try_from(value).ok())
}

fn repeated_block_event(
    properties: &Value,
    machine: &MachineInfo,
    agent_type: AuditAgentType,
) -> ToolCallAuditEvent {
    let text = |key: &str| {
        properties
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    };
    ToolCallAuditEvent {
        event_id: EVENT_ID_REPEATED_BLOCK,
        timestamp: crate::clock::iso8601_millis(crate::clock::now_ms()),
        tenant_id: NIL_TENANT_ID.to_string(),
        actor: unattributed_actor(),
        machine: withheld_machine(machine, agent_type),
        category: ToolCallCategory::ToolCall,
        action: ToolCallAction::RepeatedBlock,
        details: ToolCallDetails {
            session_id: text("sessionId"),
            tool_name: String::new(),
            rule_source: RuleSource::Admin,
            pattern: None,
            outcome: None,
            latency_ms: None,
            class: Some(text("class")).filter(|class| !class.is_empty()),
            blocks: count_of(properties, "blocks"),
            limit: count_of(properties, "limit"),
            index: None,
            cost_micro_usd: None,
            tokens: None,
        },
    }
}

fn elevated_event(
    action: ToolCallAction,
    properties: &Value,
    machine: &MachineInfo,
    agent_type: AuditAgentType,
) -> ToolCallAuditEvent {
    let text = |key: &str| {
        properties
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    };
    let event_id = if action == ToolCallAction::ElevatedRefused {
        EVENT_ID_ELEVATED_REFUSED
    } else {
        EVENT_ID_ELEVATED_SESSION
    };
    ToolCallAuditEvent {
        event_id,
        timestamp: crate::clock::iso8601_millis(crate::clock::now_ms()),
        tenant_id: NIL_TENANT_ID.to_string(),
        actor: unattributed_actor(),
        machine: withheld_machine(machine, agent_type),
        category: ToolCallCategory::ToolCall,
        action,
        details: ToolCallDetails {
            session_id: text("sessionId"),
            tool_name: text("toolName"),
            rule_source: if text("source") == "default" {
                RuleSource::Default
            } else {
                RuleSource::Admin
            },
            pattern: None,
            outcome: None,
            latency_ms: None,
            class: Some(String::from("elevated_execution")),
            blocks: None,
            limit: None,
            index: None,
            cost_micro_usd: None,
            tokens: None,
        },
    }
}

pub(crate) fn map_bus_event_keyed(
    payload: &Value,
    machine: &MachineInfo,
    agent_type: &str,
    key: Option<&fingerprint::FingerprintKey>,
) -> Option<ToolCallAuditEvent> {
    let event_type = payload.get("type").and_then(Value::as_str)?;
    let properties = payload.get("properties")?;
    let agent_type = AuditAgentType::from_name(agent_type)?;

    let (action, event_id, rule_source) = match event_type {
        "enterprise.permission.allowed" => {
            (ToolCallAction::Allowed, EVENT_ID_ALLOWED, RuleSource::Admin)
        }
        "enterprise.permission.denied" => {
            (ToolCallAction::Denied, EVENT_ID_DENIED, RuleSource::Admin)
        }
        "agent.permission.denied" => (ToolCallAction::Denied, EVENT_ID_DENIED, RuleSource::Default),
        "enterprise.permission.approved" => (
            ToolCallAction::AskApproved,
            EVENT_ID_ASK_APPROVED,
            RuleSource::User,
        ),
        "enterprise.permission.rejected" => (
            ToolCallAction::AskRejected,
            EVENT_ID_ASK_REJECTED,
            RuleSource::User,
        ),
        "enterprise.tool_call.executed" => (
            ToolCallAction::Executed,
            EVENT_ID_EXECUTED,
            RuleSource::Default,
        ),
        "policy.repeated_block" => {
            return Some(repeated_block_event(properties, machine, agent_type));
        }
        "execution.elevated_refused" => {
            return Some(elevated_event(
                ToolCallAction::ElevatedRefused,
                properties,
                machine,
                agent_type,
            ));
        }
        "execution.elevated_session" => {
            return Some(elevated_event(
                ToolCallAction::ElevatedSession,
                properties,
                machine,
                agent_type,
            ));
        }
        "harness.audit" => return harness::event(properties, machine, agent_type),
        _ => return None,
    };
    let text = |key: &str| {
        properties
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    };

    Some(ToolCallAuditEvent {
        event_id,
        timestamp: crate::clock::iso8601_millis(crate::clock::now_ms()),
        tenant_id: NIL_TENANT_ID.to_string(),
        actor: unattributed_actor(),
        machine: withheld_machine(machine, agent_type),
        category: ToolCallCategory::ToolCall,
        action,
        details: ToolCallDetails {
            session_id: text("sessionId"),
            tool_name: text("toolName"),
            rule_source,
            pattern: fingerprint::pattern_fingerprint(key, properties.get("patterns")),
            outcome: executed_outcome(action, properties),
            latency_ms: (action == ToolCallAction::Executed)
                .then(|| properties.get("latencyMs").and_then(Value::as_u64))
                .flatten(),
            class: None,
            blocks: None,
            limit: None,
            index: None,
            cost_micro_usd: None,
            tokens: None,
        },
    })
}

fn is_machine_id_shaped(value: &str) -> bool {
    let hex32 = value.len() == 32 && value.chars().all(|c| c.is_ascii_hexdigit());
    let uuid = value.len() == 36
        && value.char_indices().all(|(index, c)| match index {
            8 | 13 | 18 | 23 => c == '-',
            _ => c.is_ascii_hexdigit(),
        });
    hex32 || uuid
}

fn read_machine_id_file(path: &str) -> Option<String> {
    let raw = std::fs::read_to_string(path).ok()?;
    let line = raw.lines().next()?.trim().to_lowercase();
    is_machine_id_shaped(&line).then_some(line)
}

fn command_output(program: &str, args: &[&str]) -> Option<String> {
    let output = std::process::Command::new(program)
        .args(args)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8(output.stdout).ok()
}

fn extract_quoted_after(haystack: &str, key: &str) -> Option<String> {
    let tail = haystack.split(key).nth(1)?;
    let start = tail.find('"')? + 1;
    let rest = &tail[start..];
    let end = rest.find('"')?;
    Some(rest[..end].trim().to_lowercase())
}

fn resolve_machine_id() -> String {
    let sourced = if cfg!(target_os = "linux") {
        read_machine_id_file("/etc/machine-id")
            .or_else(|| read_machine_id_file("/var/lib/dbus/machine-id"))
    } else if cfg!(target_os = "macos") {
        command_output("/usr/sbin/ioreg", &["-rd1", "-c", "IOPlatformExpertDevice"])
            .and_then(|out| extract_quoted_after(&out, "\"IOPlatformUUID\""))
            .filter(|value| is_machine_id_shaped(value))
    } else if cfg!(target_os = "windows") {
        command_output(
            "reg.exe",
            &[
                "query",
                "HKLM\\SOFTWARE\\Microsoft\\Cryptography",
                "/v",
                "MachineGuid",
            ],
        )
        .and_then(|out| {
            out.split_whitespace().last().map(|value| {
                value
                    .trim()
                    .trim_matches('{')
                    .trim_matches('}')
                    .to_lowercase()
            })
        })
        .filter(|value| is_machine_id_shaped(value))
    } else {
        None
    };

    sourced.unwrap_or_else(|| crate::host_identity::resolve_hostname().to_lowercase())
}

fn machine_id() -> &'static str {
    static MACHINE_ID: OnceLock<String> = OnceLock::new();
    MACHINE_ID.get_or_init(resolve_machine_id)
}

fn resolve_os_user() -> String {
    crate::config::os_account_name().unwrap_or_else(crate::config::home)
}

fn os_user() -> &'static str {
    static OS_USER: OnceLock<String> = OnceLock::new();
    OS_USER.get_or_init(resolve_os_user)
}

pub(crate) fn derive_device_id(machine_id: &str, os_user: &str, client_type: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(DEVICE_ID_DOMAIN);
    for field in [machine_id, os_user, client_type] {
        hasher.update((field.len() as u64).to_be_bytes());
        hasher.update(field.as_bytes());
    }
    hex::encode(hasher.finalize())
}

pub(crate) fn host_identity() -> AuditIdentity {
    client_identity(
        AuditAgentType::from_name(&crate::heartbeat::reported_agent_type())
            .unwrap_or(AuditAgentType::Tui),
    )
}

pub(crate) fn client_identity(agent_type: AuditAgentType) -> AuditIdentity {
    AuditIdentity {
        device_id: derive_device_id(machine_id(), os_user(), agent_type.as_str()),
        agent_type: agent_type.as_str().to_string(),
    }
}

fn owner_token() -> String {
    let mut nonce = [0u8; 8];
    let suffix = getrandom::getrandom(&mut nonce)
        .map(|()| hex::encode(nonce))
        .unwrap_or_else(|_| crate::clock::now_ms().to_string());
    format!("{}-{suffix}", std::process::id())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Batch {
    pub device_id: String,
    pub sequences: Vec<u64>,
    pub body: String,
    pub key: String,
}

pub(crate) fn batch_key(device_id: &str, sequences: &[u64]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(BATCH_KEY_DOMAIN);
    hasher.update((device_id.len() as u64).to_be_bytes());
    hasher.update(device_id.as_bytes());
    for sequence in sequences {
        hasher.update(sequence.to_be_bytes());
    }
    hex::encode(hasher.finalize())
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SplitWindow {
    device_id: String,
    through: u64,
    limit: usize,
}

#[derive(Default)]
struct Observed {
    dropped: Drops,
    pending: usize,
    batch: Option<Batch>,
}

fn register_owner(state: &mut QueueState, owner: &str, now: u64) {
    state.owners.insert(owner.to_string(), now);
    state
        .owners
        .retain(|_, seen| now.saturating_sub(*seen) <= ORPHAN_AFTER_MS);
}

fn sequence_events(
    state: &mut QueueState,
    owner: &str,
    events: Vec<(AuditIdentity, DeviceAuditEvent)>,
) {
    for (identity, event) in events {
        let sequence = state.claim_sequence(&identity.device_id);
        state.pending.push(Entry {
            device_id: identity.device_id,
            agent_type: identity.agent_type,
            owner: owner.to_string(),
            sequence,
            event,
            record: None,
            routed: false,
            seal: None,
        });
    }
}

pub(crate) const CLIENT_QUOTA_DIVISOR: usize = 4;

fn is_routine_tool_record(entry: &Entry) -> bool {
    match &entry.event {
        DeviceAuditEvent::ToolCall(event) => match event.action {
            ToolCallAction::Allowed | ToolCallAction::TriggerFired => true,
            ToolCallAction::Executed => event.details.outcome == Some(ToolCallOutcome::Success),
            ToolCallAction::Denied
            | ToolCallAction::AskApproved
            | ToolCallAction::AskRejected
            | ToolCallAction::RepeatedBlock
            | ToolCallAction::ElevatedRefused
            | ToolCallAction::ElevatedSession
            | ToolCallAction::TriggerRefused
            | ToolCallAction::LoopStarted
            | ToolCallAction::LoopCandidate
            | ToolCallAction::LoopSelected
            | ToolCallAction::LoopFinished
            | ToolCallAction::LessonStored
            | ToolCallAction::LessonRefused
            | ToolCallAction::LessonRetired => false,
        },
        DeviceAuditEvent::Client(_) => false,
    }
}

fn is_client_record(entry: &Entry) -> bool {
    matches!(entry.event, DeviceAuditEvent::Client(_))
}

fn is_routine_client_record(entry: &Entry) -> bool {
    matches!(
        &entry.event,
        DeviceAuditEvent::Client(record) if record.action == ClientAuditKind::TokenRefresh
    )
}

const OVERFLOW_ORDER: [fn(&Entry) -> bool; 3] =
    [is_routine_tool_record, is_routine_client_record, |_| true];

fn drop_oldest(state: &mut QueueState, matches: fn(&Entry) -> bool, count: usize) -> usize {
    let mut remaining = count;
    state.pending.retain(|entry| {
        if remaining > 0 && matches(entry) {
            remaining -= 1;
            return false;
        }
        true
    });
    count - remaining
}

pub(crate) fn client_quota(max_buffer: usize) -> usize {
    (max_buffer / CLIENT_QUOTA_DIVISOR).max(1)
}

fn enforce_bound_by_cause(state: &mut QueueState, max_buffer: usize) -> Drops {
    let clients = state
        .pending
        .iter()
        .filter(|entry| is_client_record(entry))
        .count();
    let over_quota = clients.saturating_sub(client_quota(max_buffer));
    let mut quota_dropped = drop_oldest(state, is_routine_client_record, over_quota);
    quota_dropped += drop_oldest(state, is_client_record, over_quota - quota_dropped);
    let mut bound_dropped = 0;
    for matches in OVERFLOW_ORDER {
        let excess = state.pending.len().saturating_sub(max_buffer);
        bound_dropped += drop_oldest(state, matches, excess);
    }
    Drops {
        client_quota: quota_dropped as u64,
        queue_bound: bound_dropped as u64,
        console_rejected: 0,
    }
}

#[cfg(test)]
fn enforce_bound(state: &mut QueueState, max_buffer: usize) -> u64 {
    enforce_bound_by_cause(state, max_buffer).total()
}

fn bound_spill(spill: &mut Vec<(AuditIdentity, DeviceAuditEvent)>, max_buffer: usize) -> Drops {
    let mut state = QueueState {
        pending: spill
            .drain(..)
            .map(|(identity, event)| Entry {
                device_id: identity.device_id,
                agent_type: identity.agent_type,
                owner: String::new(),
                sequence: 0,
                event,
                record: None,
                routed: false,
                seal: None,
            })
            .collect(),
        ..QueueState::default()
    };
    let dropped = enforce_bound_by_cause(&mut state, max_buffer);
    spill.extend(state.pending.into_iter().map(|entry| {
        (
            AuditIdentity {
                device_id: entry.device_id,
                agent_type: entry.agent_type,
            },
            entry.event,
        )
    }));
    dropped
}

fn adopt_orphans(state: &mut QueueState, owner: &str) {
    let live: Vec<String> = state.owners.keys().cloned().collect();
    for entry in state.pending.iter_mut() {
        if !live.contains(&entry.owner) {
            entry.owner = owner.to_string();
        }
    }
}

fn select_batch(
    state: &QueueState,
    owner: &str,
    batch_size: usize,
    console_contract: Option<u32>,
) -> Option<Batch> {
    let mine = state
        .pending
        .iter()
        .filter(|entry| entry.owner == owner && console_compat::sendable(entry, console_contract));
    let first = mine.clone().next()?;
    let selected: Vec<&Entry> = mine
        .filter(|entry| entry.device_id == first.device_id)
        .take(batch_size)
        .collect();
    let batch = AuditBatch {
        device_id: first.device_id.clone(),
        agent_type: first.event.machine().agent_type,
        events: selected
            .iter()
            .map(|entry| match &entry.record {
                Some(record) => AuditBatchEntry {
                    sequence: entry.sequence,
                    event: None,
                    record: Some(record.clone()),
                },
                None => AuditBatchEntry {
                    sequence: entry.sequence,
                    event: Some(entry.event.clone()),
                    record: None,
                },
            })
            .collect(),
    };
    if !batch.is_valid() {
        return None;
    }
    let body = serde_json::to_string(&batch).ok()?;
    let sequences: Vec<u64> = selected.iter().map(|entry| entry.sequence).collect();
    Some(Batch {
        device_id: first.device_id.clone(),
        key: batch_key(&first.device_id, &sequences),
        sequences,
        body,
    })
}

type RoutingSource = Box<dyn Fn() -> routing::Routing + Send + Sync>;
type ForwardSink = Box<dyn Fn(&routing::Forward) + Send + Sync>;

#[cfg(not(test))]
fn default_routing() -> RoutingSource {
    Box::new(routing::live_routing)
}

#[cfg(test)]
fn default_routing() -> RoutingSource {
    Box::new(routing::unsigned_full_detail)
}

#[cfg(not(test))]
fn default_console_contract() -> ConsoleContractSource {
    Box::new(crate::console_contract::for_configured_console)
}

#[cfg(test)]
fn default_console_contract() -> ConsoleContractSource {
    Box::new(|| Some(crate::console_contract::RELEASE_CONTRACT))
}

pub(crate) struct Uploader {
    owner: String,
    identity: IdentitySource,
    clock: ClockSource,
    routing: RoutingSource,
    console_contract: ConsoleContractSource,
    forward: ForwardSink,
    last_liveness_ms: u64,
    store: Box<dyn QueueStore>,
    max_buffer: usize,
    batch_size: usize,
    spill: Vec<(AuditIdentity, DeviceAuditEvent)>,
    observed_pending: usize,
    dropped_total: u64,
    unreported_drops: Drops,
    consecutive_failures: u32,
    retry_after: Option<Duration>,
    split: Option<SplitWindow>,
}

impl Uploader {
    pub(crate) fn open(identity: IdentitySource, store: Box<dyn QueueStore>) -> Self {
        Self::open_with_clock(identity, store, Box::new(crate::clock::now_ms))
    }

    fn open_with_clock(
        identity: IdentitySource,
        store: Box<dyn QueueStore>,
        clock: ClockSource,
    ) -> Self {
        let mut uploader = Self {
            owner: owner_token(),
            identity,
            clock,
            routing: default_routing(),
            console_contract: default_console_contract(),
            forward: Box::new(|item: &routing::Forward| sink::forward_record(item)),
            last_liveness_ms: 0,
            store,
            max_buffer: DEFAULT_MAX_BUFFER,
            batch_size: DEFAULT_BATCH_SIZE,
            spill: Vec::new(),
            observed_pending: 0,
            dropped_total: 0,
            unreported_drops: Drops::default(),
            consecutive_failures: 0,
            retry_after: None,
            split: None,
        };
        uploader.sync();
        uploader
    }

    #[cfg(test)]
    pub(crate) fn with_limits(mut self, max_buffer: usize, batch_size: usize) -> Self {
        self.max_buffer = max_buffer.max(1);
        self.batch_size = batch_size.clamp(1, DEFAULT_BATCH_SIZE);
        self
    }

    #[cfg(test)]
    pub(crate) fn with_console_contract(mut self, source: ConsoleContractSource) -> Self {
        self.console_contract = source;
        self
    }

    #[cfg(test)]
    pub(crate) fn with_routing(mut self, routing: RoutingSource, forward: ForwardSink) -> Self {
        self.routing = routing;
        self.forward = forward;
        self.spill.clear();
        self
    }

    fn transact(&mut self, select: bool) -> Option<Observed> {
        let owner = self.owner.clone();
        let now = (self.clock)();
        let max_buffer = self.max_buffer;
        let batch_size = self.effective_batch_size();
        let spilled = self.spill.clone();
        let routing = (self.routing)();
        let console_contract = if select {
            (self.console_contract)()
        } else {
            None
        };
        let mut observed = Observed::default();
        let mut forwards = Vec::new();
        let committed = self.store.transact(&mut |state: &mut QueueState| {
            register_owner(state, &owner, now);
            sequence_events(state, &owner, spilled.clone());
            forwards = routing::route_records(state, &routing, now);
            let dropped = enforce_bound_by_cause(state, max_buffer);
            let batch = if select {
                adopt_orphans(state, &owner);
                select_batch(state, &owner, batch_size, console_contract)
            } else {
                None
            };
            observed = Observed {
                dropped,
                pending: state.pending.len(),
                batch,
            };
        });
        if !committed {
            return None;
        }
        for item in &forwards {
            (self.forward)(item);
        }
        self.spill.clear();
        self.observed_pending = observed.pending;
        self.count_drops(observed.dropped);
        Some(observed)
    }

    fn count_drops(&mut self, dropped: Drops) {
        self.dropped_total = self.dropped_total.saturating_add(dropped.total());
        self.unreported_drops = self.unreported_drops.merged(dropped);
    }

    fn sync(&mut self) {
        if self.transact(false).is_none() {
            let dropped = bound_spill(&mut self.spill, self.max_buffer);
            self.count_drops(dropped);
        }
    }

    pub(crate) fn record(&mut self, payload: &Value, machine: &MachineInfo) -> bool {
        let identity = (self.identity)();
        let Some(event) = map_bus_event(payload, machine, &identity.agent_type) else {
            return false;
        };
        self.enqueue_as(identity, DeviceAuditEvent::ToolCall(event));
        true
    }

    pub(crate) fn enqueue_as(&mut self, identity: AuditIdentity, event: DeviceAuditEvent) {
        let Some(event) = routing::for_edition(event, (self.routing)().full_detail) else {
            return;
        };
        self.spill.push((identity, event));
        self.sync();
    }

    pub(crate) fn due_report(&mut self) -> Option<queue::ReportWindow> {
        let now = (self.clock)();
        let mut found = None;
        let committed = self.store.transact(&mut |state: &mut QueueState| {
            found = routing::due_report(state, now);
        });
        committed.then_some(found).flatten()
    }

    pub(crate) fn report_body(&self, window: &queue::ReportWindow) -> String {
        let routing = (self.routing)();
        routing::report_body(window, routing.signer.as_deref()).to_string()
    }

    pub(crate) fn report_delivered(&mut self, window: &queue::ReportWindow) -> bool {
        self.store.transact(&mut |state: &mut QueueState| {
            routing::remove_report(state, window);
        })
    }

    pub(crate) fn due_liveness(&mut self) -> Option<String> {
        let now = (self.clock)();
        let routing = (self.routing)();
        let reporting = routing.effective_destination() == AuditDestination::OsLog;
        if !reporting || now.saturating_sub(self.last_liveness_ms) < routing::LIVENESS_INTERVAL_MS {
            return None;
        }
        let identity = (self.identity)();
        let key = routing
            .signer
            .as_deref()
            .map(|signer| signer.public_key().to_string());
        let mut body = None;
        let committed = self.store.transact(&mut |state: &mut QueueState| {
            let open = state
                .reports
                .iter()
                .any(|window| window.device_id == identity.device_id);
            body = (!open).then(|| {
                routing::liveness_body(
                    state,
                    &identity.device_id,
                    &identity.agent_type,
                    key.as_deref(),
                )
                .to_string()
            });
        });
        self.last_liveness_ms = now;
        committed.then_some(body).flatten()
    }

    pub(crate) fn pending_count(&self) -> usize {
        self.observed_pending.saturating_add(self.spill.len())
    }

    pub(crate) fn dropped_count(&self) -> u64 {
        self.dropped_total
    }

    pub(crate) fn take_drops(&mut self) -> Option<Drops> {
        if self.unreported_drops.total() == 0 {
            return None;
        }
        Some(std::mem::take(&mut self.unreported_drops))
    }

    #[cfg(test)]
    pub(crate) fn take_drop_report(&mut self) -> Option<u64> {
        self.take_drops().map(|drops| drops.total())
    }

    #[cfg(test)]
    pub(crate) fn next_sequence_for(&mut self, device_id: &str) -> u64 {
        let mut next = 0;
        let device = device_id.to_string();
        self.store
            .transact(&mut |state: &mut QueueState| next = state.next_sequence(&device));
        next
    }

    fn effective_batch_size(&self) -> usize {
        self.split
            .as_ref()
            .map_or(self.batch_size, |window| window.limit.min(self.batch_size))
            .max(1)
    }

    pub(crate) fn nominal_backoff(&self) -> Duration {
        let scaled = BASE_BACKOFF_SECS
            .checked_shl(self.consecutive_failures)
            .unwrap_or(MAX_BACKOFF_SECS);
        Duration::from_secs(scaled.min(MAX_BACKOFF_SECS))
    }

    pub(crate) fn backoff(&self) -> Duration {
        match self.retry_after {
            Some(wait) => wait.max(MIN_RETRY_WAIT),
            None => {
                let random = send::random_u64().unwrap_or_default();
                send::jittered(
                    self.nominal_backoff(),
                    Duration::from_secs(MAX_BACKOFF_SECS),
                    random,
                )
            }
        }
    }

    pub(crate) fn take_batch(&mut self) -> Option<Batch> {
        self.transact(true).and_then(|observed| observed.batch)
    }

    fn release_split(&mut self, batch: &Batch) {
        let covered = self.split.as_ref().is_some_and(|window| {
            window.device_id == batch.device_id
                && batch
                    .sequences
                    .iter()
                    .any(|sequence| *sequence >= window.through)
        });
        if covered {
            self.split = None;
        }
    }

    fn narrow(&mut self, batch: &Batch) {
        let through = batch.sequences.iter().copied().max().unwrap_or_default();
        let limit = (batch.sequences.len() / 2).max(1);
        let through = self
            .split
            .as_ref()
            .filter(|window| window.device_id == batch.device_id)
            .map_or(through, |window| window.through.max(through));
        self.split = Some(SplitWindow {
            device_id: batch.device_id.clone(),
            through,
            limit,
        });
    }

    fn drop_batch(&mut self, batch: &Batch) -> bool {
        self.consecutive_failures = 0;
        self.retry_after = None;
        self.release_split(batch);
        let Some(dropped) = self.remove(batch) else {
            return false;
        };
        self.count_drops(Drops::rejected(dropped));
        true
    }

    fn fail(&mut self, failures: u32, retry_after: Option<Duration>) -> bool {
        self.consecutive_failures = failures;
        self.retry_after = retry_after;
        false
    }

    pub(crate) fn apply(&mut self, batch: &Batch, outcome: SendOutcome) -> bool {
        match outcome {
            SendOutcome::Delivered => {
                self.consecutive_failures = 0;
                self.retry_after = None;
                self.release_split(batch);
                self.remove(batch).is_some()
            }
            SendOutcome::Rejected => self.drop_batch(batch),
            SendOutcome::Split if batch.sequences.len() > 1 => {
                self.narrow(batch);
                true
            }
            SendOutcome::Split => self.drop_batch(batch),
            SendOutcome::Retry(retry_after) => {
                self.fail(self.consecutive_failures.saturating_add(1), retry_after)
            }
            SendOutcome::TokenExpired => {
                self.fail(self.consecutive_failures.saturating_add(1), None)
            }
            SendOutcome::Refused => self.fail(u32::BITS, None),
        }
    }

    fn remove(&mut self, batch: &Batch) -> Option<u64> {
        let owner = self.owner.clone();
        let mut removed = 0u64;
        let mut remaining = 0usize;
        let committed = self.store.transact(&mut |state: &mut QueueState| {
            let before = state.pending.len();
            state.pending.retain(|entry| {
                !(entry.owner == owner
                    && entry.device_id == batch.device_id
                    && batch.sequences.contains(&entry.sequence))
            });
            removed = (before - state.pending.len()) as u64;
            remaining = state.pending.len();
        });
        if !committed {
            return None;
        }
        self.observed_pending = remaining;
        Some(removed)
    }
}

pub(crate) async fn flush(shared: &Mutex<Uploader>, sender: &dyn BatchSender) {
    for _ in 0..MAX_BATCHES_PER_FLUSH {
        let next = shared
            .lock()
            .ok()
            .and_then(|mut uploader| uploader.take_batch());
        let Some(batch) = next else {
            break;
        };
        let reply = sender.send(batch.key.clone(), batch.body.clone()).await;
        let outcome = classify_reply(reply.as_ref(), batch.sequences.len());
        drops::log_undelivered(reply.as_ref(), outcome, batch.sequences.len());
        let carry_on = shared
            .lock()
            .ok()
            .map(|mut uploader| uploader.apply(&batch, outcome))
            .unwrap_or(false);
        if !carry_on {
            break;
        }
    }
}

fn report_delivered(reply: Option<&Reply>) -> Option<bool> {
    let status = reply?.status;
    match status {
        200..=299 => Some(true),
        400 | 409 | 413 | 422 => Some(false),
        _ => None,
    }
}

pub(crate) async fn flush_reports(shared: &Mutex<Uploader>, sender: &dyn BatchSender) {
    for _ in 0..MAX_BATCHES_PER_FLUSH {
        let next = shared
            .lock()
            .ok()
            .and_then(|mut uploader| uploader.due_report());
        let Some(window) = next else {
            break;
        };
        let Some(body) = shared
            .lock()
            .ok()
            .map(|uploader| uploader.report_body(&window))
        else {
            break;
        };
        let reply = sender.send_report(body).await;
        let Some(delivered) = report_delivered(reply.as_ref()) else {
            break;
        };
        if !delivered {
            tracing::warn!(
                records = window.records,
                "the admin console refused an audit report; the window is discarded"
            );
        }
        let removed = shared
            .lock()
            .ok()
            .map(|mut uploader| uploader.report_delivered(&window))
            .unwrap_or(false);
        if !removed {
            break;
        }
    }
    let liveness = shared
        .lock()
        .ok()
        .and_then(|mut uploader| uploader.due_liveness());
    if let Some(body) = liveness {
        let _ = sender.send_report(body).await;
    }
}

fn report_drops(shared: &Mutex<Uploader>) {
    let report = shared
        .lock()
        .ok()
        .and_then(|mut uploader| uploader.take_drops());
    if let Some(drops) = report {
        drops.log();
        report_dropped(seal::EVENTS_DROPPED, drops.total());
    }
}

const DROP_REPORT_INTERVAL_MS: u64 = 60_000;

#[derive(Debug, Default)]
pub(crate) struct DropTally {
    held: BTreeMap<&'static str, u64>,
    last_report_ms: BTreeMap<&'static str, u64>,
}

impl DropTally {
    pub(crate) fn add(&mut self, reason: &'static str, count: u64, now_ms: u64) -> Option<u64> {
        let held = self.held.entry(reason).or_default();
        *held = held.saturating_add(count);
        let due = self
            .last_report_ms
            .get(reason)
            .is_none_or(|last| now_ms.saturating_sub(*last) >= DROP_REPORT_INTERVAL_MS);
        if !due || *held == 0 {
            return None;
        }
        let reported = std::mem::take(held);
        self.last_report_ms.insert(reason, now_ms);
        Some(reported)
    }
}

fn drop_tally() -> &'static Mutex<DropTally> {
    static TALLY: OnceLock<Mutex<DropTally>> = OnceLock::new();
    TALLY.get_or_init(|| Mutex::new(DropTally::default()))
}

pub(crate) fn report_integrity(reason: &'static str) {
    let identity = host_identity();
    let agent_type = AuditAgentType::from_name(&identity.agent_type).unwrap_or(AuditAgentType::Tui);
    let report = seal::IntegrityReport {
        reason,
        first_sequence: None,
        last_sequence: None,
        dropped_count: None,
    };
    let now = crate::clock::now_ms();
    let record = seal::integrity_record(&report, &MachineInfo::resolve(), agent_type, now);
    submit(identity, record);
}

pub(crate) fn report_dropped(reason: &'static str, count: u64) {
    if count == 0 {
        return;
    }
    let now = crate::clock::now_ms();
    let due = drop_tally()
        .lock()
        .ok()
        .and_then(|mut tally| tally.add(reason, count, now));
    let Some(dropped) = due else {
        return;
    };
    let identity = host_identity();
    let agent_type = AuditAgentType::from_name(&identity.agent_type).unwrap_or(AuditAgentType::Tui);
    let report = seal::IntegrityReport {
        reason,
        first_sequence: None,
        last_sequence: None,
        dropped_count: Some(dropped),
    };
    let record = seal::integrity_record(&report, &MachineInfo::resolve(), agent_type, now);
    submit(identity, record);
}

async fn wait_for_console(
    interval: Duration,
    mut resolve: impl FnMut() -> Result<Option<AdminConsole>, InvalidAdminConsole>,
) -> bool {
    loop {
        match resolve() {
            Ok(Some(_)) => return true,
            Ok(None) => return false,
            Err(_) => tokio::time::sleep(interval).await,
        }
    }
}

pub(crate) type SharedUploader = Arc<Mutex<Uploader>>;

pub(crate) enum UploadState {
    Waiting(Vec<(AuditIdentity, DeviceAuditEvent)>),
    Active(SharedUploader),
    Disabled,
}

impl UploadState {
    pub(crate) fn hold(
        &mut self,
        identity: AuditIdentity,
        event: DeviceAuditEvent,
    ) -> Option<SharedUploader> {
        match self {
            Self::Waiting(held) => {
                held.push((identity, event));
                let excess = held.len().saturating_sub(MAX_WAITING_EVENTS);
                if excess > 0 {
                    held.drain(..excess);
                    tracing::warn!(
                        dropped = excess,
                        "client audit events arrived before the audit upload started and were discarded"
                    );
                }
                None
            }
            Self::Active(shared) => Some(shared.clone()),
            Self::Disabled => None,
        }
    }

    pub(crate) fn activate(
        &mut self,
        shared: Option<SharedUploader>,
    ) -> Vec<(AuditIdentity, DeviceAuditEvent)> {
        let next = shared.map_or(Self::Disabled, Self::Active);
        match std::mem::replace(self, next) {
            Self::Waiting(held) if matches!(self, Self::Active(_)) => held,
            _ => Vec::new(),
        }
    }
}

fn upload_state() -> &'static Mutex<UploadState> {
    static STATE: OnceLock<Mutex<UploadState>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(UploadState::Waiting(Vec::new())))
}

pub(crate) fn enqueue_in(
    state: &Mutex<UploadState>,
    identity: AuditIdentity,
    event: DeviceAuditEvent,
) {
    let target = state
        .lock()
        .ok()
        .and_then(|mut guard| guard.hold(identity.clone(), event.clone()));
    if let Some(shared) = target
        && let Ok(mut uploader) = shared.lock()
    {
        uploader.enqueue_as(identity, event);
    }
}

pub(crate) fn submit(identity: AuditIdentity, event: DeviceAuditEvent) {
    enqueue_in(upload_state(), identity, event);
}

fn start_upload(shared: Option<SharedUploader>) {
    let held = upload_state()
        .lock()
        .map(|mut guard| guard.activate(shared.clone()))
        .unwrap_or_default();
    if let Some(shared) = shared
        && let Ok(mut uploader) = shared.lock()
    {
        for (identity, event) in held {
            uploader.enqueue_as(identity, event);
        }
    }
}

pub(crate) async fn watch(state: AppState) {
    let usable = wait_for_console(Duration::from_secs(CONSOLE_RETRY_SECS), || {
        resolve_admin_console_for(ConsoleConsumer::Audit)
    })
    .await;
    if !usable {
        start_upload(None);
        tracing::info!("audit upload disabled: no admin console is configured for this deployment");
        return;
    }

    let store = FileQueueStore::in_dir(&crate::config::state_dir());
    let shared = Arc::new(Mutex::new(Uploader::open(
        Box::new(host_identity),
        Box::new(store),
    )));
    start_upload(Some(shared.clone()));

    let collector = shared.clone();
    tokio::spawn(async move {
        let machine = MachineInfo::resolve();
        let mut receiver = crate::event_hub::subscribe();
        loop {
            match receiver.recv().await {
                Ok(event) => {
                    if let Ok(mut uploader) = collector.lock() {
                        uploader.record(&event.payload, &machine);
                    }
                    report_drops(&collector);
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(missed)) => {
                    tracing::warn!(
                        missed,
                        "audit consumer fell behind the event bus; decisions were lost before they could be sequenced"
                    );
                    report_dropped(seal::EVENTS_DROPPED, missed);
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    });

    let sender = HttpSender { state };
    loop {
        let delay = shared
            .lock()
            .ok()
            .map(|uploader| uploader.backoff())
            .unwrap_or_else(|| Duration::from_secs(BASE_BACKOFF_SECS));
        tokio::time::sleep(delay).await;
        flush(&shared, &sender).await;
        flush_reports(&shared, &sender).await;
        report_drops(&shared);
        if let Ok(uploader) = shared.lock() {
            tracing::debug!(
                pending = uploader.pending_count(),
                dropped = uploader.dropped_count(),
                "audit upload pass complete"
            );
        }
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod signed_tests;
