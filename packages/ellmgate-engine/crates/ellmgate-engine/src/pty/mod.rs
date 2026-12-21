use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex, OnceLock};

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Json, Response};
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde_json::{Map, Value, json};

use crate::AppState;
use crate::config;

mod output;
mod policy;
mod stream;

use output::Output;
pub use stream::pty_connect;

const READ_CHUNK: usize = 64 * 1024;
const DEFAULT_ROWS: u16 = 24;
const DEFAULT_COLS: u16 = 80;

struct Session {
    info: Value,
    directory: String,
    master: Option<Box<dyn MasterPty + Send>>,
    child: Box<dyn Child + Send + Sync>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    output: Output,
}

fn registry() -> &'static Mutex<HashMap<String, Session>> {
    static REGISTRY: OnceLock<Mutex<HashMap<String, Session>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

fn exists(id: &str) -> bool {
    registry()
        .lock()
        .map(|guard| guard.contains_key(id))
        .unwrap_or(false)
}

fn parse_body(body: &Bytes) -> Value {
    if body.is_empty() {
        return json!({});
    }
    serde_json::from_slice(body).unwrap_or_else(|_| json!({}))
}

fn not_found() -> Response {
    crate::api_errors::ApiError::not_found("terminal").into_response()
}

fn internal_error() -> Response {
    crate::api_errors::ApiError::new(crate::api_errors::ErrorCode::InternalError).into_response()
}

fn fallback_shell() -> String {
    if cfg!(target_os = "windows") {
        return std::env::var("COMSPEC")
            .ok()
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| String::from("cmd.exe"));
    }
    if cfg!(target_os = "macos") {
        return String::from("/bin/zsh");
    }
    if let Some(path) = crate::tools::trusted_program::find("bash") {
        return path.to_string_lossy().to_string();
    }
    String::from("/bin/sh")
}

fn preferred_shell() -> String {
    if let Ok(shell) = std::env::var("SHELL")
        && !shell.is_empty()
    {
        return shell;
    }
    fallback_shell()
}

fn default_cwd(directory: &str) -> String {
    if !directory.is_empty() {
        return directory.to_string();
    }
    std::env::current_dir()
        .map(|path| path.to_string_lossy().to_string())
        .unwrap_or_default()
}

fn tail(id: &str, count: usize) -> String {
    let chars: Vec<char> = id.chars().collect();
    let start = chars.len().saturating_sub(count);
    chars[start..].iter().collect()
}

fn info_json(
    id: &str,
    title: &str,
    command: &str,
    args: &[String],
    cwd: &str,
    status: &str,
    pid: u32,
) -> Value {
    let mut map = Map::new();
    map.insert(String::from("id"), json!(id));
    map.insert(String::from("title"), json!(title));
    map.insert(String::from("command"), json!(command));
    map.insert(String::from("args"), json!(args));
    map.insert(String::from("cwd"), json!(cwd));
    map.insert(String::from("status"), json!(status));
    map.insert(String::from("pid"), json!(pid));
    Value::Object(map)
}

fn fanout(id: &str, bytes: Vec<u8>) -> bool {
    let Ok(mut guard) = registry().lock() else {
        return false;
    };
    let Some(session) = guard.get_mut(id) else {
        return false;
    };
    session.output.publish(bytes);
    true
}

fn finish_exit(id: &str) {
    let removed = {
        match registry().lock() {
            Ok(mut guard) => guard.remove(id),
            Err(_) => None,
        }
    };
    let Some(mut session) = removed else {
        return;
    };
    let exit_code = session
        .child
        .wait()
        .map(|status| status.exit_code() as i64)
        .unwrap_or(0);
    session.output.exit(exit_code);
    crate::event_hub::publish(
        &session.directory,
        crate::event_kind::EventKind::TerminalExited,
        json!({ "id": id, "exitCode": exit_code }),
    );
}

fn spawn_reader(id: String, mut reader: Box<dyn Read + Send>) {
    std::thread::spawn(move || {
        let mut buffer = [0u8; READ_CHUNK];
        loop {
            match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => {
                    if !fanout(&id, buffer[..count].to_vec()) {
                        return;
                    }
                }
                Err(_) => break,
            }
        }
        finish_exit(&id);
    });
}

#[cfg(windows)]
fn watch_child_exit(id: String) {
    std::thread::spawn(move || {
        loop {
            let closed_master = {
                let Ok(mut sessions) = registry().lock() else {
                    return;
                };
                let Some(session) = sessions.get_mut(&id) else {
                    return;
                };
                session
                    .child
                    .try_wait()
                    .ok()
                    .flatten()
                    .and_then(|_| session.master.take())
            };
            if let Some(master) = closed_master {
                drop(master);
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    });
}

pub async fn pty_list(State(_state): State<AppState>) -> Response {
    let mut list: Vec<Value> = registry()
        .lock()
        .map(|guard| guard.values().map(|session| session.info.clone()).collect())
        .unwrap_or_default();
    list.sort_by(|left, right| {
        let left_id = left.get("id").and_then(Value::as_str).unwrap_or_default();
        let right_id = right.get("id").and_then(Value::as_str).unwrap_or_default();
        left_id.cmp(right_id)
    });
    Json(Value::Array(list)).into_response()
}

pub async fn pty_get(State(_state): State<AppState>, Path(id): Path<String>) -> Response {
    let info = registry()
        .lock()
        .ok()
        .and_then(|guard| guard.get(&id).map(|session| session.info.clone()));
    match info {
        Some(info) => Json(info).into_response(),
        None => not_found(),
    }
}

pub async fn pty_create(
    State(_state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if !policy::allows_raw_shell() {
        return policy::refusal();
    }
    let directory = config::request_directory(&headers);
    let input = parse_body(&body);

    let command = input
        .get("command")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(preferred_shell);
    let mut args: Vec<String> = input
        .get("args")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    if command.ends_with("sh") {
        args.push(String::from("-l"));
    }
    let cwd = input
        .get("cwd")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| default_cwd(&directory));

    let Ok(program) = crate::tools::trusted_program::shell_program(&command) else {
        return internal_error();
    };
    let mut cmd = CommandBuilder::new(&program);
    for arg in &args {
        cmd.arg(arg);
    }
    cmd.cwd(&cwd);
    for (key, _) in std::env::vars_os() {
        if crate::tools::shell_invocation::is_engine_internal(&key.to_string_lossy()) {
            cmd.env_remove(key);
        }
    }
    for (key, value) in crate::network_proxy::tool_env(false) {
        cmd.env(key, value);
    }
    if let Some(env) = input.get("env").and_then(Value::as_object) {
        for (key, value) in env {
            if let Some(value) = value.as_str() {
                cmd.env(key, value);
            }
        }
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("ELLMGATE_TERMINAL", "1");
    if cfg!(target_os = "windows") {
        cmd.env("LC_ALL", "C.UTF-8");
        cmd.env("LC_CTYPE", "C.UTF-8");
        cmd.env("LANG", "C.UTF-8");
    }

    let pty_system = native_pty_system();
    let pair = match pty_system.openpty(PtySize {
        rows: DEFAULT_ROWS,
        cols: DEFAULT_COLS,
        pixel_width: 0,
        pixel_height: 0,
    }) {
        Ok(pair) => pair,
        Err(_) => return internal_error(),
    };
    let child = match pair.slave.spawn_command(cmd) {
        Ok(child) => child,
        Err(_) => return internal_error(),
    };
    let reader = match pair.master.try_clone_reader() {
        Ok(reader) => reader,
        Err(_) => return internal_error(),
    };
    let writer = match pair.master.take_writer() {
        Ok(writer) => writer,
        Err(_) => return internal_error(),
    };
    let master = pair.master;
    drop(pair.slave);

    let pid = child.process_id().unwrap_or(0);
    let id = crate::id_mint::mint_string(crate::id_mint::EidKind::Terminal);
    let title = input
        .get("title")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("Terminal {}", tail(&id, 4)));
    let info = info_json(&id, &title, &command, &args, &cwd, "running", pid);

    let session = Session {
        info: info.clone(),
        directory: directory.clone(),
        master: Some(master),
        child,
        writer: Arc::new(Mutex::new(writer)),
        output: Output::new(output::SCROLLBACK_BYTES),
    };
    if let Ok(mut guard) = registry().lock() {
        guard.insert(id.clone(), session);
    }
    spawn_reader(id.clone(), reader);
    #[cfg(windows)]
    watch_child_exit(id.clone());
    crate::event_hub::publish(
        &directory,
        crate::event_kind::EventKind::TerminalCreated,
        json!({ "info": info }),
    );
    Json(info).into_response()
}

pub async fn pty_update(
    State(_state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let directory = config::request_directory(&headers);
    let input = parse_body(&body);

    let updated = {
        let Ok(mut guard) = registry().lock() else {
            return not_found();
        };
        let Some(session) = guard.get_mut(&id) else {
            return not_found();
        };
        if let Some(title) = input
            .get("title")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            && let Value::Object(map) = &mut session.info
        {
            map.insert(String::from("title"), json!(title));
        }
        if let Some(size) = input.get("size")
            && let Some(master) = &session.master
        {
            let rows = size
                .get("rows")
                .and_then(Value::as_u64)
                .unwrap_or(DEFAULT_ROWS as u64) as u16;
            let cols = size
                .get("cols")
                .and_then(Value::as_u64)
                .unwrap_or(DEFAULT_COLS as u64) as u16;
            let _ = master.resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            });
        }
        session.info.clone()
    };

    crate::event_hub::publish(
        &directory,
        crate::event_kind::EventKind::TerminalChanged,
        json!({ "info": updated }),
    );
    Json(updated).into_response()
}

pub async fn pty_remove(
    State(_state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let directory = config::request_directory(&headers);
    let removed = match registry().lock() {
        Ok(mut guard) => guard.remove(&id),
        Err(_) => None,
    };
    let Some(mut session) = removed else {
        return not_found();
    };
    let _ = session.child.kill();
    crate::event_hub::publish(
        &directory,
        crate::event_kind::EventKind::TerminalDeleted,
        json!({ "id": id }),
    );
    StatusCode::NO_CONTENT.into_response()
}

pub(crate) fn terminate_all() -> usize {
    let drained: Vec<(String, Session)> = match registry().lock() {
        Ok(mut guard) => guard.drain().collect(),
        Err(_) => Vec::new(),
    };
    let count = drained.len();
    for (id, mut session) in drained {
        let _ = session.child.kill();
        session.output.close_all();
        crate::event_hub::publish(
            &session.directory,
            crate::event_kind::EventKind::TerminalDeleted,
            json!({ "id": id }),
        );
    }
    count
}

#[cfg(test)]
mod stream_tests;
#[cfg(test)]
#[path = "registry_tests.rs"]
mod tests;
