use super::*;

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
            master: pair.master,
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
