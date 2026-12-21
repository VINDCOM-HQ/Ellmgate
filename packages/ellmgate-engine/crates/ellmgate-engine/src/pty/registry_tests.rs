use super::*;

static REGISTRY_TEST_LOCK: Mutex<()> = Mutex::new(());

fn long_running_command() -> CommandBuilder {
    if cfg!(target_os = "windows") {
        let mut command = CommandBuilder::new("cmd.exe");
        command.args(["/C", "ping", "-n", "60", "127.0.0.1"]);
        command
    } else {
        let mut command = CommandBuilder::new("sleep");
        command.arg("60");
        command
    }
}

#[test]
fn terminating_all_terminals_kills_them_and_closes_their_subscribers() {
    let _lock = REGISTRY_TEST_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let pair = native_pty_system()
        .openpty(PtySize {
            rows: DEFAULT_ROWS,
            cols: DEFAULT_COLS,
            pixel_width: 0,
            pixel_height: 0,
        })
        .expect("pty");
    let mut child = pair
        .slave
        .spawn_command(long_running_command())
        .expect("spawn");
    let killer = child.clone_killer();
    let writer = pair.master.take_writer().expect("writer");
    let mut terminal_output = Output::new(64);
    let mut attached = terminal_output.attach(4);
    let id = format!("pty_terminate_test_{}", std::process::id());
    let probe = child.process_id();
    registry().lock().expect("registry").insert(
        id.clone(),
        Session {
            info: json!({ "id": id }),
            directory: String::from("terminate-test"),
            master: Some(pair.master),
            child: Box::new(ProbeChild(killer, probe)),
            writer: Arc::new(Mutex::new(writer)),
            output: terminal_output,
        },
    );
    assert!(terminate_all() >= 1);
    assert!(!registry().lock().expect("registry").contains_key(&id));
    assert!(attached.output.try_recv().is_err());
    assert!(attached.output.is_closed());
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    let mut exited = false;
    while std::time::Instant::now() < deadline {
        if child.try_wait().ok().flatten().is_some() {
            exited = true;
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    assert!(exited, "the terminal process must be terminated");
}

#[cfg(windows)]
#[test]
fn a_finished_conpty_process_delivers_exit_without_waiting_for_an_explicit_close() {
    let _lock = REGISTRY_TEST_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let pair = native_pty_system()
        .openpty(PtySize {
            rows: DEFAULT_ROWS,
            cols: DEFAULT_COLS,
            pixel_width: 0,
            pixel_height: 0,
        })
        .expect("pty");
    let mut command = CommandBuilder::new("cmd.exe");
    command.arg("/D");
    command.env("PROMPT", "ellmgate-pty-test$G");
    let child = pair.slave.spawn_command(command).expect("spawn");
    let reader = pair.master.try_clone_reader().expect("reader");
    let writer = pair.master.take_writer().expect("writer");
    drop(pair.slave);
    let id = String::from("pty_conpty_exit");
    let writer = Arc::new(Mutex::new(writer));
    let mut output = Output::new(64);
    let mut attached = output.attach(32);
    registry().lock().expect("registry").insert(
        id.clone(),
        Session {
            info: json!({ "id": id }),
            directory: String::from("conpty-exit-test"),
            master: Some(pair.master),
            child,
            writer: Arc::clone(&writer),
            output,
        },
    );
    spawn_reader(id.clone(), reader);
    watch_child_exit(id.clone());
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .expect("test runtime");
    let result = runtime.block_on(async {
        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            let mut output = Vec::new();
            let mut reported_cursor = false;
            let mut exit_sent = false;
            while let Some(frame) = attached.output.recv().await {
                match frame {
                    output::Frame::Output(bytes) if !exit_sent => {
                        output.extend_from_slice(&bytes);
                        if !reported_cursor && output.windows(4).any(|bytes| bytes == b"\x1b[6n") {
                            writer
                                .lock()
                                .expect("writer")
                                .write_all(b"\x1b[1;1R")
                                .expect("cursor report");
                            reported_cursor = true;
                        }
                        const PROMPT: &[u8] = b"ellmgate-pty-test>";
                        if output.windows(PROMPT.len()).any(|bytes| bytes == PROMPT) {
                            writer
                                .lock()
                                .expect("writer")
                                .write_all(b"exit 7\r")
                                .expect("exit command");
                            exit_sent = true;
                        }
                    }
                    output::Frame::Exited(code) => return Some(code),
                    _ => {}
                }
            }
            None
        })
        .await
    });
    let removed = registry().lock().expect("registry").remove(&id);
    if let Some(mut session) = removed {
        let _ = session.child.kill();
    }
    assert_eq!(result.expect("pseudoconsole exit"), Some(7));
}

#[derive(Debug)]
struct ProbeChild(
    Box<dyn portable_pty::ChildKiller + Send + Sync>,
    Option<u32>,
);

impl portable_pty::ChildKiller for ProbeChild {
    fn kill(&mut self) -> std::io::Result<()> {
        self.0.kill()
    }

    fn clone_killer(&self) -> Box<dyn portable_pty::ChildKiller + Send + Sync> {
        self.0.clone_killer()
    }
}

impl Child for ProbeChild {
    fn try_wait(&mut self) -> std::io::Result<Option<portable_pty::ExitStatus>> {
        Ok(None)
    }

    fn wait(&mut self) -> std::io::Result<portable_pty::ExitStatus> {
        Err(std::io::Error::other("not waitable"))
    }

    fn process_id(&self) -> Option<u32> {
        self.1
    }

    #[cfg(windows)]
    fn as_raw_handle(&self) -> Option<std::os::windows::io::RawHandle> {
        None
    }
}

#[test]
fn tail_returns_last_chars() {
    assert_eq!(tail("pty_abcd1234", 4), "1234");
    assert_eq!(tail("ab", 4), "ab");
}

#[test]
fn info_json_preserves_field_order() {
    let info = info_json(
        "pty_1",
        "Terminal 1",
        "/bin/zsh",
        &[],
        "/tmp",
        "running",
        42,
    );
    let serialized = serde_json::to_string(&info).unwrap();
    assert_eq!(
        serialized,
        r#"{"id":"pty_1","title":"Terminal 1","command":"/bin/zsh","args":[],"cwd":"/tmp","status":"running","pid":42}"#
    );
}
