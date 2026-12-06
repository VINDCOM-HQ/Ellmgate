use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde::Serialize;
use serde_json::{Value, json};

use crate::agents_md_state::{self as store, BackupEntry, Layout, RepoState};
use ellmgate_engine_api::event_data::InstructionsSyncFailure;

type SyncFailure = (InstructionsSyncFailure, String);

pub(crate) const MANAGED_FILE: &str = "agents-md.json";
pub(crate) const MANAGED_SIG_FILE: &str = "agents-md.json.sig";
const TARGET_FILE: &str = "AGENTS.md";
const PAYLOAD_VERSION: u64 = 1;
const MAX_CONTENT_BYTES: usize = 65_536;
const MAX_NAME_CHARS: usize = 128;
const MAX_ACTIVE_DIRECTORIES: usize = 64;
const MAX_AUDIT_BYTES: u64 = 1_048_576;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Template {
    pub name: String,
    pub sha256: String,
    pub content: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Managed {
    Absent,
    Removed,
    Assigned(Template),
    Invalid,
}

#[derive(Debug, Clone)]
pub(crate) struct Context {
    pub data_root: PathBuf,
    pub managed_dir: PathBuf,
}

impl Context {
    pub(crate) fn resolve() -> Option<Self> {
        Some(Self {
            data_root: crate::storage::data_dir(),
            managed_dir: crate::enrollment::console::provisioned_dir()?,
        })
    }

    fn layout(&self) -> Layout {
        Layout::new(&self.data_root)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Action {
    Created,
    Replaced,
    Updated,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Skip {
    EmptyDirectory,
    RelativeDirectory,
    OutsideWorktree,
    NotGit,
    NoWorktree,
    RootOrHome,
    NotAssigned,
    InvalidPayload,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Report {
    pub action: Action,
    pub worktree: String,
    pub template_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_dir: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<InstructionsSyncFailure>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Outcome {
    Skipped(Skip),
    Unchanged,
    Removed,
    Synced(Report),
}

fn has_control_characters(value: &str) -> bool {
    value.chars().any(char::is_control)
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub(crate) fn parse_template(value: &Value) -> Option<Template> {
    if value.get("version").and_then(Value::as_u64) != Some(PAYLOAD_VERSION) {
        return None;
    }
    let name = value.get("name").and_then(Value::as_str)?;
    let sha256 = value.get("sha256").and_then(Value::as_str)?;
    let content = value.get("content").and_then(Value::as_str)?;
    validated_template(name, sha256, content)
}

fn validated_template(name: &str, sha256: &str, content: &str) -> Option<Template> {
    let name_valid = !name.trim().is_empty()
        && name.chars().count() <= MAX_NAME_CHARS
        && !has_control_characters(name);
    let content_valid =
        !content.is_empty() && content.len() <= MAX_CONTENT_BYTES && !content.contains('\0');
    let digest_valid = is_sha256_hex(sha256) && store::sha256_hex(content.as_bytes()) == sha256;
    (name_valid && content_valid && digest_valid).then(|| Template {
        name: name.to_string(),
        sha256: sha256.to_string(),
        content: content.to_string(),
    })
}

pub(crate) fn parse_managed(raw: &str) -> Managed {
    let Ok(value) = serde_json::from_str::<Value>(raw) else {
        return Managed::Invalid;
    };
    if value.get("removed").and_then(Value::as_bool) == Some(true) {
        return Managed::Removed;
    }
    parse_template(&value).map_or(Managed::Invalid, Managed::Assigned)
}

pub(crate) fn read_managed(dir: &Path) -> Managed {
    let raw = match std::fs::read_to_string(dir.join(MANAGED_FILE)) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Managed::Absent,
        Err(_) => return Managed::Invalid,
    };
    let Ok(signature) = std::fs::read_to_string(dir.join(MANAGED_SIG_FILE)) else {
        return Managed::Invalid;
    };
    let Some(key) = crate::local_integrity::key(dir) else {
        return Managed::Invalid;
    };
    if !crate::provision::hmac_verify(
        crate::provision::MacPurpose::AgentsMd,
        &raw,
        signature.trim(),
        &key,
    ) {
        return Managed::Invalid;
    }
    parse_managed(&raw)
}

pub(crate) fn managed_document(
    delivered: Option<&ellmgate_engine_config::AgentsMdTemplate>,
) -> Option<String> {
    match delivered {
        None => Some(json!({ "removed": true }).to_string()),
        Some(template) => validated_template(&template.name, &template.sha256, &template.content)
            .map(|template| {
                json!({
                    "version": PAYLOAD_VERSION,
                    "name": template.name,
                    "sha256": template.sha256,
                    "content": template.content,
                })
                .to_string()
            }),
    }
}

pub(crate) fn write_managed(
    dir: &Path,
    delivered: Option<&ellmgate_engine_config::AgentsMdTemplate>,
    signing_key: &str,
) -> Result<(), String> {
    let Some(document) = managed_document(delivered) else {
        tracing::warn!(
            "the delivered AGENTS.md template failed its integrity check; keeping the previous one"
        );
        return Ok(());
    };
    let signature = crate::provision::hmac_sign(
        crate::provision::MacPurpose::AgentsMd,
        &document,
        signing_key,
    )
    .ok_or("Could not sign the AGENTS.md template.")?;
    store::write_private_atomic(&dir.join(MANAGED_SIG_FILE), signature.as_bytes())?;
    store::write_private_atomic(&dir.join(MANAGED_FILE), document.as_bytes())
}

fn process_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn reported_failures() -> &'static Mutex<HashSet<String>> {
    static REPORTED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    REPORTED.get_or_init(|| Mutex::new(HashSet::new()))
}

fn first_report(marker: String) -> bool {
    reported_failures()
        .lock()
        .map(|mut seen| seen.insert(marker))
        .unwrap_or(true)
}

fn clear_reports(repo_key: &str) {
    if let Ok(mut seen) = reported_failures().lock() {
        seen.retain(|marker| !marker.starts_with(repo_key));
    }
}

pub(crate) fn ensure_contains(root: &Path, directory: &Path) -> Result<(), Skip> {
    if directory.starts_with(root) {
        Ok(())
    } else {
        Err(Skip::OutsideWorktree)
    }
}

pub(crate) fn resolve_root(directory: &str) -> Result<PathBuf, Skip> {
    if directory.trim().is_empty() {
        return Err(Skip::EmptyDirectory);
    }
    if !Path::new(directory).is_absolute() {
        return Err(Skip::RelativeDirectory);
    }
    if !crate::project::is_git(directory) {
        return Err(Skip::NotGit);
    }
    let start = dunce::canonicalize(directory).map_err(|_| Skip::NoWorktree)?;
    let toplevel = crate::project::worktree(&start.to_string_lossy());
    let root = dunce::canonicalize(&toplevel).map_err(|_| Skip::NoWorktree)?;
    if !root.is_dir() {
        return Err(Skip::NoWorktree);
    }
    ensure_contains(&root, &start)?;
    if crate::project::is_root_or_home(&root.to_string_lossy()) {
        return Err(Skip::RootOrHome);
    }
    Ok(root)
}

fn unsafe_target(target: &Path) -> bool {
    std::fs::symlink_metadata(target)
        .map(|meta| meta.file_type().is_symlink() || meta.is_dir())
        .unwrap_or(false)
}

fn read_existing(target: &Path) -> Result<Option<Vec<u8>>, String> {
    match std::fs::read(target) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("Could not read the existing AGENTS.md: {error}")),
    }
}

fn compact_timestamp(ms: u64) -> String {
    crate::clock::iso8601_millis(ms)
        .chars()
        .filter(|ch| !matches!(ch, '-' | ':' | '.'))
        .collect()
}

fn write_backup(
    layout: &Layout,
    repo_key: &str,
    target: &Path,
    bytes: &[u8],
    sha256: &str,
) -> Result<BackupEntry, String> {
    let dir = layout.backup_dir(repo_key);
    store::ensure_private_dir(&dir)?;
    let now = crate::clock::now_ms();
    let stem = format!("{}-{}", compact_timestamp(now), &sha256[..8]);
    let path = dir.join(format!("{stem}.AGENTS.md"));
    store::write_private_atomic(&path, bytes)?;
    let sidecar = json!({
        "originalPath": target.to_string_lossy(),
        "sha256": sha256,
        "createdAt": crate::clock::iso8601_millis(now),
    });
    store::write_private_atomic(
        &dir.join(format!("{stem}.json")),
        sidecar.to_string().as_bytes(),
    )?;
    Ok(BackupEntry {
        sha256: sha256.to_string(),
        path: path.to_string_lossy().into_owned(),
        created_at: now,
        original: false,
    })
}

fn remove_backup_files(pruned: &[BackupEntry]) {
    for entry in pruned {
        let path = PathBuf::from(&entry.path);
        let _ = std::fs::remove_file(&path);
        let sidecar = entry
            .path
            .strip_suffix(".AGENTS.md")
            .map(|stem| PathBuf::from(format!("{stem}.json")));
        if let Some(sidecar) = sidecar {
            let _ = std::fs::remove_file(sidecar);
        }
    }
}

fn write_target(target: &Path, content: &str) -> Result<(), SyncFailure> {
    use std::io::Write;
    let temp = store::temp_sibling(target);
    let written = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp)
        .and_then(|mut file| {
            file.write_all(content.as_bytes())?;
            file.sync_all()
        });
    if let Err(error) = written {
        let _ = std::fs::remove_file(&temp);
        return Err((
            InstructionsSyncFailure::WriteFailed,
            format!("Could not write AGENTS.md: {error}"),
        ));
    }
    if let Ok(meta) = std::fs::metadata(target) {
        let _ = std::fs::set_permissions(&temp, meta.permissions());
    }
    std::fs::rename(&temp, target).map_err(|error| {
        let _ = std::fs::remove_file(&temp);
        (
            InstructionsSyncFailure::ReplaceFailed,
            format!("Could not replace AGENTS.md: {error}"),
        )
    })
}

fn audit(layout: &Layout, action: &str, repo_key: &str, template: Option<&Template>) {
    let entry = json!({
        "at": crate::clock::iso8601_millis(crate::clock::now_ms()),
        "action": action,
        "repoKey": repo_key,
        "sha256": template.map(|value| value.sha256.clone()),
        "templateName": template.map(|value| value.name.clone()),
    });
    store::append_audit(layout, &entry, MAX_AUDIT_BYTES);
}

fn publish(directory: &str, report: &Report) {
    let properties = serde_json::to_value(report).unwrap_or_else(|_| json!({}));
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::WorkspaceInstructionsSynced,
        properties,
    );
}

fn failure(
    layout: &Layout,
    repo_key: &str,
    root: &Path,
    directory: &str,
    template: &Template,
    (reason, detail): SyncFailure,
) -> Outcome {
    let report = Report {
        action: Action::Failed,
        worktree: root.to_string_lossy().into_owned(),
        template_name: template.name.clone(),
        backup_path: None,
        backup_dir: None,
        reason: Some(reason),
    };
    if first_report(format!("{repo_key}:{}:{reason:?}", template.sha256)) {
        tracing::warn!(reason = ?reason, detail = %detail, "AGENTS.md sync failed");
        audit(layout, "failed", repo_key, Some(template));
        publish(directory, &report);
    }
    Outcome::Synced(report)
}

fn already_current(layout: &Layout, repo_key: &str, target: &Path, template: &Template) -> bool {
    let matches_file = std::fs::read(target)
        .map(|bytes| store::sha256_hex(&bytes) == template.sha256)
        .unwrap_or(false);
    matches_file
        && store::load(layout).repos.get(repo_key).is_some_and(|repo| {
            repo.written_sha256 == template.sha256 && repo.template_name == template.name
        })
}

fn record(
    layout: &Layout,
    repo_key: &str,
    root: &Path,
    template: &Template,
    backups: Vec<BackupEntry>,
) -> Result<(), String> {
    let repo = RepoState {
        root: root.to_string_lossy().into_owned(),
        written_sha256: template.sha256.clone(),
        template_name: template.name.clone(),
        written_at: crate::clock::now_ms(),
        backups,
    };
    store::update(layout, |state| store::with_repo(state, repo_key, repo)).map(|_| ())
}

fn apply(
    layout: &Layout,
    repo_key: &str,
    root: &Path,
    directory: &str,
    template: &Template,
) -> Outcome {
    let target = root.join(TARGET_FILE);
    if unsafe_target(&target) {
        return failure(
            layout,
            repo_key,
            root,
            directory,
            template,
            (
                InstructionsSyncFailure::UnsafeTarget,
                String::from("AGENTS.md is a symlink or a directory, so it was left alone."),
            ),
        );
    }
    if already_current(layout, repo_key, &target, template) {
        return Outcome::Unchanged;
    }
    let _guard = process_lock()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let _file_lock = match store::lock_exclusive(&layout.repo_lock_file(repo_key)) {
        Ok(lock) => lock,
        Err(error) => {
            let failed = (InstructionsSyncFailure::LockFailed, error);
            return failure(layout, repo_key, root, directory, template, failed);
        }
    };
    if unsafe_target(&target) {
        return failure(
            layout,
            repo_key,
            root,
            directory,
            template,
            (
                InstructionsSyncFailure::UnsafeTarget,
                String::from("AGENTS.md is a symlink or a directory, so it was left alone."),
            ),
        );
    }
    let existing = match read_existing(&target) {
        Ok(existing) => existing,
        Err(error) => {
            let failed = (InstructionsSyncFailure::ReadFailed, error);
            return failure(layout, repo_key, root, directory, template, failed);
        }
    };
    let previous = store::load(layout).repos.get(repo_key).cloned();
    let previous_backups = previous
        .as_ref()
        .map(|repo| repo.backups.clone())
        .unwrap_or_default();
    let existing_sha = existing.as_deref().map(store::sha256_hex);

    if existing_sha.as_deref() == Some(template.sha256.as_str()) {
        return match record(layout, repo_key, root, template, previous_backups) {
            Ok(()) => Outcome::Unchanged,
            Err(error) => {
                let failed = (InstructionsSyncFailure::StateFailed, error);
                failure(layout, repo_key, root, directory, template, failed)
            }
        };
    }

    let written_by_engine = previous
        .as_ref()
        .zip(existing_sha.as_deref())
        .is_some_and(|(repo, sha)| repo.written_sha256 == sha);
    let action = match (&existing, written_by_engine) {
        (None, _) => Action::Created,
        (Some(_), true) => Action::Updated,
        (Some(_), false) => Action::Replaced,
    };

    let (backups, backup_path) = match (action, existing.as_deref(), existing_sha.as_deref()) {
        (Action::Replaced, Some(bytes), Some(sha)) => {
            match previous_backups.iter().find(|entry| entry.sha256 == sha) {
                Some(found) => (previous_backups.clone(), Some(found.path.clone())),
                None => match write_backup(layout, repo_key, &target, bytes, sha) {
                    Ok(entry) => {
                        let path = entry.path.clone();
                        let (kept, pruned) = store::retain_backups(&previous_backups, entry);
                        remove_backup_files(&pruned);
                        (kept, Some(path))
                    }
                    Err(error) => {
                        let failed = (InstructionsSyncFailure::BackupFailed, error);
                        return failure(layout, repo_key, root, directory, template, failed);
                    }
                },
            }
        }
        _ => (previous_backups, None),
    };

    if let Err(failed) = write_target(&target, &template.content) {
        return failure(layout, repo_key, root, directory, template, failed);
    }
    if let Err(error) = record(layout, repo_key, root, template, backups) {
        tracing::warn!(error = %error, "AGENTS.md was written but its sync state was not saved");
    }
    clear_reports(repo_key);

    let report = Report {
        action,
        worktree: root.to_string_lossy().into_owned(),
        template_name: template.name.clone(),
        backup_dir: backup_path
            .as_ref()
            .map(|_| layout.backup_dir(repo_key).to_string_lossy().into_owned()),
        backup_path,
        reason: None,
    };
    let label = match action {
        Action::Created => "created",
        Action::Replaced => "replaced",
        Action::Updated => "updated",
        Action::Failed => "failed",
    };
    tracing::info!(
        action = label,
        "AGENTS.md synced from the assigned template"
    );
    audit(layout, label, repo_key, Some(template));
    publish(directory, &report);
    Outcome::Synced(report)
}

fn forget(layout: &Layout, repo_key: &str) -> Outcome {
    let tracked = store::load(layout).repos.contains_key(repo_key);
    if !tracked {
        return Outcome::Removed;
    }
    match store::update(layout, |state| store::without_repo(state, repo_key)) {
        Ok(_) => {
            tracing::info!("AGENTS.md template no longer assigned; leaving the file in place");
            audit(layout, "removed", repo_key, None);
        }
        Err(error) => {
            tracing::warn!(error = %error, "could not drop the AGENTS.md sync state");
        }
    }
    Outcome::Removed
}

pub(crate) fn sync_directory(ctx: &Context, directory: &str) -> Outcome {
    let root = match resolve_root(directory) {
        Ok(root) => root,
        Err(skip) => return Outcome::Skipped(skip),
    };
    let layout = ctx.layout();
    let repo_key = store::repo_key(&root);
    match read_managed(&ctx.managed_dir) {
        Managed::Absent => Outcome::Skipped(Skip::NotAssigned),
        Managed::Invalid => {
            if first_report(String::from("managed:invalid")) {
                tracing::warn!("the managed AGENTS.md template failed verification; not syncing");
            }
            Outcome::Skipped(Skip::InvalidPayload)
        }
        Managed::Removed => forget(&layout, &repo_key),
        Managed::Assigned(template) => apply(&layout, &repo_key, &root, directory, &template),
    }
}

fn active() -> &'static Mutex<Vec<String>> {
    static ACTIVE: OnceLock<Mutex<Vec<String>>> = OnceLock::new();
    ACTIVE.get_or_init(|| Mutex::new(Vec::new()))
}

pub(crate) fn remember(directory: &str) {
    if directory.trim().is_empty() {
        return;
    }
    if let Ok(mut directories) = active().lock() {
        directories.retain(|existing| existing != directory);
        directories.push(directory.to_string());
        let overflow = directories.len().saturating_sub(MAX_ACTIVE_DIRECTORIES);
        directories.drain(..overflow);
    }
}

pub(crate) fn active_directories() -> Vec<String> {
    active()
        .lock()
        .map(|directories| directories.clone())
        .unwrap_or_default()
}

pub(crate) fn resync_directories(ctx: &Context, directories: &[String]) -> Vec<Outcome> {
    directories
        .iter()
        .map(|directory| sync_directory(ctx, directory))
        .collect()
}

fn run(directory: &str) -> Outcome {
    match Context::resolve() {
        Some(ctx) => sync_directory(&ctx, directory),
        None => Outcome::Skipped(Skip::NotAssigned),
    }
}

pub(crate) fn sync_in_background(directory: &str) {
    remember(directory);
    let directory = directory.to_string();
    crate::blocking::spawn_blocking(move || run(&directory));
}

pub(crate) async fn sync_before_turn(directory: &str) {
    remember(directory);
    let directory = directory.to_string();
    let _ = crate::blocking::spawn_blocking(move || run(&directory)).await;
}

pub(crate) async fn resync_active() {
    let directories = active_directories();
    if directories.is_empty() {
        return;
    }
    let _ = crate::blocking::spawn_blocking(move || {
        Context::resolve().map(|ctx| resync_directories(&ctx, &directories))
    })
    .await;
}

fn managed_summary(managed: &Managed) -> Value {
    match managed {
        Managed::Absent => json!({ "state": "none" }),
        Managed::Removed => json!({ "state": "removed" }),
        Managed::Invalid => json!({ "state": "invalid" }),
        Managed::Assigned(template) => json!({
            "state": "assigned",
            "templateName": template.name,
            "sha256": template.sha256,
        }),
    }
}

pub(crate) fn status_for(ctx: &Context, directory: &str) -> Value {
    let managed = read_managed(&ctx.managed_dir);
    let repository = resolve_root(directory).ok().map(|root| {
        let layout = ctx.layout();
        let repo_key = store::repo_key(&root);
        let file_sha = std::fs::read(root.join(TARGET_FILE))
            .ok()
            .map(|bytes| store::sha256_hex(&bytes));
        let synced = match &managed {
            Managed::Assigned(template) => file_sha.as_deref() == Some(template.sha256.as_str()),
            _ => false,
        };
        json!({
            "worktree": root.to_string_lossy(),
            "repoKey": repo_key,
            "fileSha256": file_sha,
            "inSync": synced,
            "state": store::load(&layout).repos.get(&repo_key),
            "backupDir": layout.backup_dir(&repo_key).to_string_lossy(),
        })
    });
    json!({
        "managed": managed_summary(&managed),
        "repository": repository,
    })
}

pub(crate) async fn instructions(directory: String) -> Value {
    let snapshot = crate::blocking::spawn_blocking(move || {
        Context::resolve().map(|ctx| status_for(&ctx, &directory))
    })
    .await
    .ok()
    .flatten();
    snapshot.unwrap_or_else(|| json!({ "managed": { "state": "unavailable" }, "repository": null }))
}

#[cfg(test)]
#[path = "agents_md_tests.rs"]
mod tests;
