mod detection;
mod inventory;
mod languages;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Instant;

use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{Mutex as AsyncMutex, Semaphore};
use tokio_util::sync::CancellationToken;

use crate::permission::TargetKind;
use crate::tools::ToolResult;
use inventory::Inventory;

pub(crate) const NAME: &str = "repository_lookup";

const MAX_CACHE_ENTRIES: usize = 4;
#[cfg(test)]
pub(crate) static TEST_CACHE_GUARD: AsyncMutex<()> = AsyncMutex::const_new(());
const MAX_QUERY_BYTES: usize = 256;
const MAX_FOLDER_BYTES: usize = 512;
static CACHE: LazyLock<Mutex<HashMap<PathBuf, Arc<Slot>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static WORKERS: Semaphore = Semaphore::const_new(2);
static WARMERS: Semaphore = Semaphore::const_new(2);

struct Slot {
    snapshot: AsyncMutex<Option<Arc<Inventory>>>,
    accessed: Mutex<Instant>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    query: String,
    folder: Option<String>,
}

fn root(directory: &str) -> Option<PathBuf> {
    if crate::bot_seam::hooks().active() || crate::project::is_root_or_home(directory) {
        return None;
    }
    let path = Path::new(directory);
    if !path.is_absolute() {
        return None;
    }
    dunce::canonicalize(path)
        .ok()
        .filter(|path| path.is_dir() && detection::is_code_workspace(path))
}

pub(crate) fn available(directory: &str) -> bool {
    root(directory).is_some()
}

fn read_rules(directory: &str, agent: &str) -> Vec<Value> {
    crate::agent::agent_permission(directory, agent)
        .into_iter()
        .filter(|rule| {
            rule.get("permission")
                .and_then(Value::as_str)
                .is_some_and(|name| crate::permission::wildcard_match("read", name))
        })
        .collect()
}

fn can_read(path: &Path, rules: &[Value]) -> bool {
    path.to_str().is_some_and(|path| {
        crate::permission::decide(TargetKind::Text, "read", &path.replace('\\', "/"), rules)
            == "allow"
    })
}

fn slot_for(root: &Path) -> anyhow::Result<Arc<Slot>> {
    let mut cache = CACHE
        .lock()
        .map_err(|_| anyhow::anyhow!("Repository index unavailable"))?;
    if let Some(slot) = cache.get(root) {
        if let Ok(mut accessed) = slot.accessed.lock() {
            *accessed = Instant::now();
        }
        return Ok(slot.clone());
    }
    if cache.len() == MAX_CACHE_ENTRIES {
        let idle = cache
            .iter()
            .filter(|(_, slot)| Arc::strong_count(slot) == 1)
            .min_by_key(|(_, slot)| slot.accessed.lock().ok().map(|time| *time))
            .map(|(scope, _)| scope.clone())
            .ok_or_else(|| anyhow::anyhow!("Repository indexing is busy"))?;
        cache.remove(&idle);
    }
    let slot = Arc::new(Slot {
        snapshot: AsyncMutex::new(None),
        accessed: Mutex::new(Instant::now()),
    });
    cache.insert(root.to_path_buf(), slot.clone());
    Ok(slot)
}

async fn current(root: PathBuf) -> anyhow::Result<Arc<Inventory>> {
    let slot = crate::blocking::spawn_blocking({
        let root = root.clone();
        move || slot_for(&root)
    })
    .await??;
    let mut snapshot = slot.snapshot.lock().await;
    let worker = WORKERS.acquire().await?;
    let previous = snapshot.clone();
    let cancelled = CancellationToken::new();
    let _cancel_on_drop = cancelled.clone().drop_guard();
    let inventory = Arc::new(
        crate::blocking::spawn_blocking(move || {
            let _worker = worker;
            inventory::build(&root, previous.as_deref(), &cancelled)
        })
        .await??,
    );
    *snapshot = Some(inventory.clone());
    Ok(inventory)
}

pub(crate) fn warm(directory: &str) {
    let Ok(permit) = WARMERS.try_acquire() else {
        return;
    };
    let directory = directory.to_owned();
    tokio::spawn(async move {
        let _permit = permit;
        let Some(root) = root(&directory) else {
            return;
        };
        if current(root).await.is_err() {
            tracing::debug!("Could not warm the repository index");
        }
    });
}

async fn wait_for_model(directory: &str, cancel: &CancellationToken) -> anyhow::Result<()> {
    let Some(root) = root(directory) else {
        return Ok(());
    };
    tokio::select! {
        biased;
        () = cancel.cancelled() => anyhow::bail!("Repository indexing cancelled"),
        result = current(root) => result.map(|_| ()),
    }
}

pub(crate) async fn index_failure(
    directory: &str,
    cancel: &CancellationToken,
) -> Option<crate::model_stream::StreamOutcome> {
    let result = wait_for_model(directory, cancel).await;
    if cancel.is_cancelled() {
        return Some(crate::model_stream::StreamOutcome {
            finish_reason: String::from("aborted"),
            aborted: true,
            ..Default::default()
        });
    }
    result
        .err()
        .map(|error| crate::model_stream::StreamOutcome {
            finish_reason: String::from("repository_index_failed"),
            error: Some(error.to_string()),
            ..Default::default()
        })
}

fn normalized_query(query: &str) -> Option<String> {
    if query.len() > MAX_QUERY_BYTES || query.chars().any(char::is_control) {
        return None;
    }
    let query = query.trim().to_lowercase();
    (!query.is_empty() && query.len() <= MAX_QUERY_BYTES).then_some(query)
}

pub(crate) fn permission_query(input: &Value) -> Option<String> {
    normalized_query(input.get("query")?.as_str()?)
}

pub(crate) fn definition() -> Value {
    json!({
        "type": "function",
        "function": {
            "name": NAME,
            "description": "Find source locations and related paths in the code workspace index. Use a short symbol, filename, or topic, then read the relevant lines when needed.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "minLength": 1, "maxLength": MAX_QUERY_BYTES },
                    "folder": { "type": "string", "maxLength": MAX_FOLDER_BYTES, "description": "Optional workspace-relative folder" }
                },
                "required": ["query"],
                "additionalProperties": false
            }
        }
    })
}

pub(crate) async fn lookup(
    directory: &str,
    agent: &str,
    input: &Value,
    cancel: &CancellationToken,
) -> anyhow::Result<ToolResult> {
    let request: Request = serde_json::from_value(input.clone())
        .map_err(|_| anyhow::anyhow!("Invalid repository lookup arguments"))?;
    let query = normalized_query(&request.query)
        .ok_or_else(|| anyhow::anyhow!("Invalid repository lookup query"))?;
    let folder = request.folder.as_deref().unwrap_or("");
    anyhow::ensure!(
        folder.len() <= MAX_FOLDER_BYTES
            && !folder.chars().any(char::is_control)
            && inventory::valid_folder(Path::new(folder)),
        "The lookup folder must be a workspace-relative path"
    );
    let root = root(directory).ok_or_else(|| anyhow::anyhow!("Repository index unavailable"))?;
    let rules = read_rules(directory, agent);
    let inventory = tokio::select! {
        biased;
        () = cancel.cancelled() => anyhow::bail!("Repository lookup cancelled"),
        result = current(root.clone()) => result?,
    };
    anyhow::ensure!(
        rules == read_rules(directory, agent),
        "Repository access changed. Retry the lookup."
    );
    let lookup_rules = rules.clone();
    let folder = PathBuf::from(folder);
    let worker = tokio::select! {
        biased;
        () = cancel.cancelled() => anyhow::bail!("Repository lookup cancelled"),
        result = WORKERS.acquire() => result?,
    };
    let stop = cancel.clone();
    let output = crate::blocking::spawn_blocking(move || {
        let _worker = worker;
        inventory.lookup(&query, &folder, &stop, |relative, verify_ignores| {
            let path = root.join(relative);
            path.starts_with(&root)
                && can_read(&path, &lookup_rules)
                && dunce::canonicalize(&path).is_ok_and(|resolved| resolved == path)
                && (!verify_ignores || inventory::visible_now(&root, Path::new(relative), &stop))
        })
    })
    .await??;
    anyhow::ensure!(!cancel.is_cancelled(), "Repository lookup cancelled");
    anyhow::ensure!(
        rules == read_rules(directory, agent),
        "Repository access changed. Retry the lookup."
    );
    Ok(ToolResult {
        title: String::from("Repository lookup"),
        output,
        metadata: None,
    })
}

#[cfg(test)]
pub(crate) async fn hold_snapshot_until<T>(
    directory: &str,
    run: impl std::future::Future<Output = T>,
) -> T {
    let root = root(directory).expect("the fixture is an eligible code workspace");
    let slot = slot_for(&root).unwrap();
    let _held = slot.snapshot.lock().await;
    run.await
}

#[cfg(test)]
mod tests;
