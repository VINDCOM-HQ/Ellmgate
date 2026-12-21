use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::seal::{
    QUEUE_MISSING, QUEUE_TAMPERED, QUEUE_UNREADABLE, QUEUE_UNSEALED, Sealer, Tamper,
};
use super::{AuditIdentity, MachineInfo};
use crate::device_api::audit_batch::DeviceAuditEvent;

pub(crate) const QUEUE_FILE: &str = "engine-audit-queue-v2.json";
pub(crate) const LOCK_FILE: &str = "engine-audit-queue-v2.lock";
pub(super) const INIT_LOCK_FILE: &str = "engine-audit-queue-v2.init.lock";
const SEQUENCE_FLOOR_SCALE: u64 = 1_000;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Entry {
    pub device_id: String,
    pub agent_type: String,
    pub owner: String,
    pub sequence: u64,
    pub event: DeviceAuditEvent,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub record: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub routed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seal: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReportWindow {
    pub device_id: String,
    pub agent_type: String,
    pub first_sequence: u64,
    pub last_sequence: u64,
    pub records: u64,
    pub integrity_alerts: u64,
    pub prev: String,
    pub head: String,
    pub key: String,
    pub opened_ms: u64,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QueueState {
    #[serde(default)]
    pub sequence_floor: u64,
    #[serde(default)]
    pub devices: BTreeMap<String, u64>,
    #[serde(default)]
    pub owners: BTreeMap<String, u64>,
    #[serde(default)]
    pub pending: Vec<Entry>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub heads: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reports: Vec<ReportWindow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seal: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Finding {
    Intact,
    Tampered(Vec<Tamper>),
    Missing,
    Unreadable,
}

impl Finding {
    pub(crate) fn reason(&self) -> Option<&'static str> {
        match self {
            Self::Intact => None,
            Self::Tampered(_) => Some(QUEUE_TAMPERED),
            Self::Missing => Some(QUEUE_MISSING),
            Self::Unreadable => Some(QUEUE_UNREADABLE),
        }
    }
}

impl QueueState {
    pub(crate) fn next_sequence(&self, device_id: &str) -> u64 {
        self.devices
            .get(device_id)
            .copied()
            .unwrap_or(self.sequence_floor)
    }

    pub(crate) fn claim_sequence(&mut self, device_id: &str) -> u64 {
        let sequence = self.next_sequence(device_id);
        self.devices
            .insert(device_id.to_string(), sequence.saturating_add(1));
        sequence
    }
}

pub(crate) trait QueueStore: Send + Sync {
    fn transact(&self, apply: &mut dyn FnMut(&mut QueueState)) -> bool;
}

pub(crate) struct FileQueueStore {
    queue_path: PathBuf,
    lock_path: PathBuf,
    sealer: Option<Sealer>,
    unsealed_unreported: std::sync::atomic::AtomicBool,
}

struct PendingQueueLock {
    file: File,
    first_writer: Option<File>,
}

fn lock_options() -> OpenOptions {
    let mut options = OpenOptions::new();
    options.read(true).write(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    options
}

fn lock_regular_file(file: &File) -> std::io::Result<()> {
    if !file.metadata()?.is_file() {
        return Err(std::io::Error::other("audit lock requires a regular file"));
    }
    file.lock()
}

impl PendingQueueLock {
    fn open(path: &Path) -> std::io::Result<Self> {
        let startup = lock_options()
            .create(true)
            .open(path.with_file_name(INIT_LOCK_FILE))?;
        lock_regular_file(&startup)?;
        match lock_options().create_new(true).open(path) {
            Ok(file) => Ok(Self {
                file,
                first_writer: Some(startup),
            }),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Ok(Self {
                file: lock_options().open(path)?,
                first_writer: None,
            }),
            Err(error) => Err(error),
        }
    }

    fn acquire(self) -> std::io::Result<(File, bool)> {
        lock_regular_file(&self.file)?;
        Ok((self.file, self.first_writer.is_none()))
    }
}

fn host_integrity_report(
    fallback: &AuditIdentity,
    reason: &str,
) -> (AuditIdentity, DeviceAuditEvent) {
    (
        fallback.clone(),
        super::seal::integrity_record(
            &super::seal::IntegrityReport {
                reason,
                first_sequence: None,
                last_sequence: None,
                dropped_count: None,
            },
            &MachineInfo::resolve(),
            crate::device_api::audit_batch::AuditAgentType::from_name(&fallback.agent_type)
                .unwrap_or(crate::device_api::audit_batch::AuditAgentType::Tui),
            crate::clock::now_ms(),
        ),
    )
}

pub(crate) fn record_unsealed(state: &mut QueueState) {
    let (identity, event) = host_integrity_report(&super::host_identity(), QUEUE_UNSEALED);
    append(state, identity, event);
}

pub(crate) fn record_finding(state: &mut QueueState, finding: &Finding) {
    let Some(reason) = finding.reason() else {
        return;
    };
    let fallback = super::host_identity();
    let tampers = match finding {
        Finding::Tampered(tampers) => tampers.clone(),
        Finding::Intact | Finding::Missing | Finding::Unreadable => Vec::new(),
    };
    let reports = if tampers.is_empty() {
        vec![host_integrity_report(&fallback, reason)]
    } else {
        super::seal::tamper_reports(
            &tampers,
            reason,
            &fallback,
            &MachineInfo::resolve(),
            crate::clock::now_ms(),
        )
    };
    tracing::warn!(
        reason,
        reports = reports.len(),
        "the audit upload queue failed its integrity check; the finding is recorded as an audit event"
    );
    for (identity, event) in reports {
        append(state, identity, event);
    }
}

fn append(state: &mut QueueState, identity: AuditIdentity, event: DeviceAuditEvent) {
    let full_detail = crate::audit_sink_seam::hooks().full_detail();
    let Some(event) = super::routing::for_edition(event, full_detail) else {
        return;
    };
    let sequence = state.claim_sequence(&identity.device_id);
    state.pending.push(Entry {
        device_id: identity.device_id,
        agent_type: identity.agent_type,
        owner: String::new(),
        sequence,
        event,
        record: None,
        routed: false,
        seal: None,
    });
}

impl FileQueueStore {
    pub(crate) fn in_dir(dir: &Path) -> Self {
        Self::with_sealer(dir, crate::local_integrity::key(dir).and_then(Sealer::new))
    }

    pub(crate) fn with_sealer(dir: &Path, sealer: Option<Sealer>) -> Self {
        if sealer.is_none() {
            tracing::warn!(
                "the device integrity key is unavailable, so the audit upload queue is not sealed; the console is told with an audit_queue_unsealed integrity failure"
            );
        }
        Self {
            queue_path: dir.join(QUEUE_FILE),
            lock_path: dir.join(LOCK_FILE),
            unsealed_unreported: std::sync::atomic::AtomicBool::new(sealer.is_none()),
            sealer,
        }
    }

    fn try_transact(&self, apply: &mut dyn FnMut(&mut QueueState)) -> std::io::Result<()> {
        if let Some(parent) = self.queue_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let (lock_file, queue_existed) = PendingQueueLock::open(&self.lock_path)?.acquire()?;
        let (mut state, finding) = self.read_state(queue_existed)?;
        record_finding(&mut state, &finding);
        let report_unsealed = self
            .unsealed_unreported
            .swap(false, std::sync::atomic::Ordering::SeqCst);
        if report_unsealed {
            record_unsealed(&mut state);
        }
        apply(&mut state);
        if let Some(sealer) = &self.sealer {
            sealer.seal(&mut state);
        }
        if let Err(error) = self.write_state(&state) {
            if report_unsealed {
                self.unsealed_unreported
                    .store(true, std::sync::atomic::Ordering::SeqCst);
            }
            return Err(error);
        }
        drop(lock_file);
        Ok(())
    }

    fn floor_state() -> QueueState {
        QueueState {
            sequence_floor: crate::clock::now_ms().saturating_mul(SEQUENCE_FLOOR_SCALE),
            ..QueueState::default()
        }
    }

    pub(crate) fn read_state(&self, queue_existed: bool) -> std::io::Result<(QueueState, Finding)> {
        let raw = match std::fs::read_to_string(&self.queue_path) {
            Ok(raw) => raw,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(if queue_existed {
                    (Self::floor_state(), Finding::Missing)
                } else {
                    (QueueState::default(), Finding::Intact)
                });
            }
            Err(error) => return Err(error),
        };
        if let Ok(state) = serde_json::from_str::<QueueState>(&raw) {
            let tampers = self
                .sealer
                .as_ref()
                .map(|sealer| sealer.verify(&state))
                .unwrap_or_default();
            let finding = if tampers.is_empty() {
                Finding::Intact
            } else {
                Finding::Tampered(tampers)
            };
            return Ok((state, finding));
        }
        let now = crate::clock::now_ms();
        std::fs::rename(
            &self.queue_path,
            self.queue_path.with_extension(format!("unreadable-{now}")),
        )?;
        tracing::warn!(
            "audit queue state was unreadable and has been set aside; sequences restart above a time based floor"
        );
        Ok((Self::floor_state(), Finding::Unreadable))
    }

    fn write_state(&self, state: &QueueState) -> std::io::Result<()> {
        let encoded = serde_json::to_vec(state).map_err(std::io::Error::other)?;
        let staging = self.queue_path.with_extension("tmp");
        let mut file = open_private(&staging)?;
        file.write_all(&encoded)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&staging, &self.queue_path)
    }
}

#[cfg(unix)]
fn open_private(path: &Path) -> std::io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .mode(0o600)
        .open(path)
}

#[cfg(not(unix))]
fn open_private(path: &Path) -> std::io::Result<File> {
    OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .open(path)
}

impl QueueStore for FileQueueStore {
    fn transact(&self, apply: &mut dyn FnMut(&mut QueueState)) -> bool {
        match self.try_transact(apply) {
            Ok(()) => true,
            Err(error) => {
                tracing::warn!(%error, "audit queue update failed; events stay buffered in memory");
                false
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_writer_holds_the_startup_lock_until_the_queue_is_locked() -> std::io::Result<()> {
        let dir = ellmgate_safe_remove::ScratchDir::new("audit-lock-")?;
        let path = dir.path().join(LOCK_FILE);
        let first = PendingQueueLock::open(&path)?;
        let startup = lock_options().open(dir.path().join(INIT_LOCK_FILE))?;
        assert!(matches!(
            startup.try_lock(),
            Err(std::fs::TryLockError::WouldBlock)
        ));
        let (held, existed) = first.acquire()?;
        assert!(!existed);
        startup.try_lock()?;
        drop(startup);
        let second = PendingQueueLock::open(&path)?;
        assert!(matches!(
            second.file.try_lock(),
            Err(std::fs::TryLockError::WouldBlock)
        ));
        drop(held);
        let (held, existed) = second.acquire()?;
        assert!(existed);
        drop(held);
        dir.remove()
    }
}
