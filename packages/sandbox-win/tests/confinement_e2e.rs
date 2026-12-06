#![cfg(windows)]

use std::io::{ErrorKind, Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::time::{Duration, Instant};

const HELPER: &str = env!("CARGO_BIN_EXE_ellmgate-sandbox");

struct Scratch {
    root: PathBuf,
    workspace: PathBuf,
    state: PathBuf,
    home: PathBuf,
}

impl Scratch {
    fn new(label: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "ellmgate-sandbox-confine-{label}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let root = std::fs::canonicalize(&root)
            .map(|path| PathBuf::from(path.to_string_lossy().trim_start_matches(r"\\?\")))
            .unwrap();
        let workspace = root.join("ws");
        let state = root.join("state");
        let home = root.join("home");
        for dir in [&workspace, &state, &home] {
            std::fs::create_dir_all(dir).unwrap();
        }
        Self {
            root,
            workspace,
            state,
            home,
        }
    }

    fn run(&self, mode: &str, shell: &str, extra: &[&str], command: &str) -> Output {
        Command::new(HELPER)
            .args([
                "--mode",
                mode,
                "--workspace",
                &self.workspace.to_string_lossy(),
                "--state-dir",
                &self.state.to_string_lossy(),
                "--home",
                &self.home.to_string_lossy(),
                "--shell",
                shell,
            ])
            .args(extra)
            .arg("--")
            .arg(command)
            .output()
            .unwrap()
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn describe(output: &Output) -> String {
    format!(
        "exit {:?}\nstdout: {}\nstderr: {}",
        output.status.code(),
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    )
}

fn icacls(path: &Path) -> String {
    let output = Command::new("icacls").arg(path).output().unwrap();
    String::from_utf8_lossy(&output.stdout).into_owned()
}

const NETWORKS: [&[&str]; 2] = [&["--allow-net"], &[]];

fn sandbox_accounts_installed() -> bool {
    Command::new(HELPER)
        .arg("account-status")
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false)
}

fn skip_without_accounts(test: &str) -> bool {
    if sandbox_accounts_installed() {
        return false;
    }
    eprintln!(
        "skipping {test}: the sandbox accounts are not installed on this machine (an administrator runs `ellmgate-sandbox.exe install-account`)"
    );
    true
}

fn write_command(shell: &str) -> &'static str {
    if shell == "cmd.exe" {
        "echo inside>inside.txt & echo outside>..\\outside.txt"
    } else {
        "Set-Content -LiteralPath inside.txt -Value inside; try { Set-Content -LiteralPath ..\\outside.txt -Value outside -ErrorAction Stop } catch { 'refused' }"
    }
}

fn assert_writes_confined(mode: &str, shell: &str, network: &[&str]) {
    let scratch = Scratch::new(&format!("{mode}-{}-{}", &shell[..3], network.len()));
    let output = scratch.run(mode, shell, network, write_command(shell));
    let context = format!("{mode} {shell} {network:?}\n{}", describe(&output));
    assert!(scratch.workspace.join("inside.txt").is_file(), "{context}");
    assert!(!scratch.root.join("outside.txt").exists(), "{context}");
}

#[test]
fn workspace_mode_confines_cmd_writes_to_the_workspace_with_and_without_network() {
    for network in NETWORKS {
        assert_writes_confined("workspace", "cmd.exe", network);
    }
}

#[test]
fn powershell_runs_with_writes_confined_to_the_workspace_as_a_sandbox_account() {
    if skip_without_accounts(
        "powershell_runs_with_writes_confined_to_the_workspace_as_a_sandbox_account",
    ) {
        return;
    }
    for network in NETWORKS {
        assert_writes_confined("workspace", "powershell.exe", network);
    }
}

#[test]
fn powershell_starts_in_full_language_mode_in_the_workspace_as_a_sandbox_account() {
    if skip_without_accounts(
        "powershell_starts_in_full_language_mode_in_the_workspace_as_a_sandbox_account",
    ) {
        return;
    }
    let scratch = Scratch::new("ps-language");
    let output = scratch.run(
        "workspace",
        "powershell.exe",
        &["--allow-net"],
        "$ExecutionContext.SessionState.LanguageMode; $PWD.Path",
    );
    let stdout = String::from_utf8_lossy(&output.stdout).replace("\r\n", "\n");
    let expected = format!("FullLanguage\n{}", scratch.workspace.to_string_lossy());
    assert_eq!(stdout.trim(), expected, "{}", describe(&output));
}

#[test]
fn powershell_is_refused_before_anything_runs_whenever_the_command_runs_in_an_appcontainer() {
    let open = vec!["--allow-net".to_string()];
    let without_accounts = if sandbox_accounts_installed() {
        vec![]
    } else {
        vec![("workspace", vec![]), ("workspace", open.clone())]
    };
    let launches = [
        ("workspace", proxy_ports(9)),
        ("strict", vec![]),
        ("strict", proxy_ports(9)),
        ("strict", open),
    ]
    .into_iter()
    .chain(without_accounts);
    for (mode, network) in launches {
        let scratch = Scratch::new(&format!("ps-confined-{mode}-{}", network.len()));
        let extra: Vec<&str> = network.iter().map(String::as_str).collect();
        let output = scratch.run(
            mode,
            "powershell.exe",
            &extra,
            "Set-Content -LiteralPath ran.txt -Value x",
        );
        let context = format!("{mode} {network:?}\n{}", describe(&output));
        assert_eq!(output.status.code(), Some(3), "{context}");
        assert!(
            String::from_utf8_lossy(&output.stderr).contains("cmd.exe"),
            "{context}"
        );
        assert!(!scratch.workspace.join("ran.txt").exists(), "{context}");
    }
}

#[test]
fn strict_mode_confines_cmd_writes_with_and_without_network() {
    for network in NETWORKS {
        assert_writes_confined("strict", "cmd.exe", network);
    }
}

#[test]
fn an_allowed_path_outside_the_workspace_is_writable_and_its_siblings_are_not() {
    let scratch = Scratch::new("allow-path");
    let allowed = scratch.root.join("allowed");
    std::fs::create_dir_all(&allowed).unwrap();
    for (mode, network) in [("strict", &["--allow-net"][..]), ("workspace", &[][..])] {
        let extra: Vec<&str> = ["--allow-path", allowed.to_str().unwrap()]
            .into_iter()
            .chain(network.iter().copied())
            .collect();
        let output = scratch.run(
            mode,
            "cmd.exe",
            &extra,
            "echo a>..\\allowed\\granted.txt & echo b>..\\sibling.txt",
        );
        let context = format!("{mode}\n{}", describe(&output));
        assert!(allowed.join("granted.txt").is_file(), "{context}");
        assert!(!scratch.root.join("sibling.txt").exists(), "{context}");
        let _ = std::fs::remove_file(allowed.join("granted.txt"));
    }
}

fn current_user_sid() -> String {
    let output = Command::new("whoami")
        .args(["/user", "/fo", "csv", "/nh"])
        .output()
        .unwrap();
    let text = String::from_utf8_lossy(&output.stdout);
    text.trim()
        .rsplit(',')
        .next()
        .unwrap()
        .trim_matches('"')
        .to_string()
}

#[test]
fn strict_mode_works_in_a_folder_the_user_may_modify_but_not_relabel() {
    let scratch = Scratch::new("no-write-owner");
    let user = format!("*{}:(OI)(CI)M", current_user_sid());
    let locked = Command::new("icacls")
        .arg(&scratch.workspace)
        .args([
            "/inheritance:r",
            "/grant:r",
            &user,
            "/grant:r",
            "*S-1-5-18:(OI)(CI)F",
        ])
        .output()
        .unwrap();
    assert!(locked.status.success(), "{}", describe(&locked));
    for (network, command) in [
        (&["--allow-net"][..], "echo inside>inside.txt"),
        (&[][..], "echo inside>inside-offline.txt"),
    ] {
        let output = scratch.run("strict", "cmd.exe", network, command);
        assert_eq!(
            output.status.code(),
            Some(0),
            "{network:?}\n{}",
            describe(&output)
        );
    }
    assert!(scratch.workspace.join("inside.txt").is_file());
    assert!(scratch.workspace.join("inside-offline.txt").is_file());
}

#[test]
fn no_run_relabels_or_regrants_the_home_folder_or_labels_the_workspace() {
    let scratch = Scratch::new("labels");
    let home_before = icacls(&scratch.home);
    for (mode, network) in [
        ("strict", &["--allow-net"][..]),
        ("strict", &[][..]),
        ("workspace", &["--allow-net"][..]),
        ("workspace", &[][..]),
    ] {
        let output = scratch.run(mode, "cmd.exe", network, "echo x>inside.txt");
        assert_eq!(output.status.code(), Some(0), "{}", describe(&output));
    }
    let home_after = icacls(&scratch.home);
    if sandbox_accounts_installed() {
        let added: Vec<&str> = home_after
            .lines()
            .filter(|line| !home_before.contains(line.trim()))
            .collect();
        assert!(
            added
                .iter()
                .all(|line| line.contains("Ellmgate Sandbox Users:(OI)(CI)(RX)")),
            "{home_after}"
        );
    } else {
        assert_eq!(home_after, home_before);
    }
    for folder in [&scratch.workspace, &scratch.state] {
        assert!(
            !icacls(folder).contains("Mandatory Label"),
            "{}",
            icacls(folder)
        );
    }
}

struct Listener {
    socket: TcpListener,
}

impl Listener {
    fn new() -> Self {
        let socket = TcpListener::bind("127.0.0.1:0").unwrap();
        socket.set_nonblocking(true).unwrap();
        Self { socket }
    }

    fn port(&self) -> u16 {
        self.socket.local_addr().unwrap().port()
    }

    fn connected(&self) -> bool {
        match self.socket.accept() {
            Ok(_) => true,
            Err(error) if error.kind() == ErrorKind::WouldBlock => false,
            Err(error) => panic!("accept failed: {error}"),
        }
    }

    fn serve_one(self) -> std::thread::JoinHandle<bool> {
        std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(20);
            while Instant::now() < deadline {
                match self.socket.accept() {
                    Ok((mut stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                        let mut buffer = [0u8; 2048];
                        let _ = stream.read(&mut buffer);
                        let _ = stream.write_all(
                            b"HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\nreached",
                        );
                        return true;
                    }
                    Err(error) if error.kind() == ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(50));
                    }
                    Err(_) => return false,
                }
            }
            false
        })
    }
}

fn curl(port: u16) -> String {
    format!("curl.exe -s -m 5 --noproxy * http://127.0.0.1:{port}/")
}

#[test]
fn a_command_without_network_access_cannot_reach_a_local_service_in_either_mode() {
    for mode in ["workspace", "strict"] {
        let scratch = Scratch::new(&format!("net-denied-{mode}"));
        let listener = Listener::new();
        let output = scratch.run(mode, "cmd.exe", &[], &curl(listener.port()));
        assert_ne!(
            output.status.code(),
            Some(0),
            "{mode}\n{}",
            describe(&output)
        );
        assert!(!listener.connected(), "{mode}\n{}", describe(&output));
    }
}

#[test]
fn a_strict_command_with_network_access_never_reaches_a_local_service_unless_local_services_are_allowed(
) {
    let scratch = Scratch::new("net-open-strict-internet");
    let listener = Listener::new();
    let output = scratch.run(
        "strict",
        "cmd.exe",
        &["--allow-net"],
        &curl(listener.port()),
    );
    assert_ne!(output.status.code(), Some(0), "{}", describe(&output));
    assert!(!listener.connected(), "{}", describe(&output));
}

#[test]
fn a_command_with_network_access_reaches_a_local_service_in_either_mode() {
    let launches: [(&str, &[&str]); 2] = [
        ("workspace", &["--allow-net"]),
        ("strict", &["--allow-net", "--allow-local-services"]),
    ];
    for (mode, flags) in launches {
        let scratch = Scratch::new(&format!("net-open-{mode}"));
        let listener = Listener::new();
        let port = listener.port();
        let served = listener.serve_one();
        let output = scratch.run(mode, "cmd.exe", flags, &curl(port));
        let context = format!("{mode}\n{}", describe(&output));
        assert!(served.join().unwrap(), "{context}");
        assert_eq!(
            String::from_utf8_lossy(&output.stdout),
            "reached",
            "{context}"
        );
    }
}

struct ProfileProbe {
    dir: PathBuf,
    secret: PathBuf,
}

impl ProfileProbe {
    fn new(label: &str) -> Self {
        let profile = std::env::var_os("USERPROFILE").expect("USERPROFILE is set");
        let dir = PathBuf::from(profile).join(format!(
            "ellmgate-sandbox-read-probe-{label}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let secret = dir.join("secret.txt");
        std::fs::write(&secret, "profile-secret").unwrap();
        Self { dir, secret }
    }
}

impl Drop for ProfileProbe {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn read_command(paths: &[&Path]) -> String {
    paths
        .iter()
        .map(|path| format!("type \"{}\"", path.display()))
        .collect::<Vec<_>>()
        .join(" & ")
}

#[test]
fn strict_mode_cannot_read_the_user_profile_outside_the_workspace_with_or_without_network() {
    let probe = ProfileProbe::new("strict");
    for network in NETWORKS {
        let scratch = Scratch::new(&format!("read-strict-{}", network.len()));
        let allowed = scratch.root.join("allowed");
        std::fs::create_dir_all(&allowed).unwrap();
        std::fs::write(allowed.join("granted.txt"), "allowed-path-content").unwrap();
        std::fs::write(scratch.workspace.join("mine.txt"), "workspace-content").unwrap();
        let sibling = scratch.root.join("sibling.txt");
        std::fs::write(&sibling, "sibling-content").unwrap();
        let extra: Vec<&str> = ["--allow-path", allowed.to_str().unwrap()]
            .into_iter()
            .chain(network.iter().copied())
            .collect();
        let command = read_command(&[
            &scratch.workspace.join("mine.txt"),
            &allowed.join("granted.txt"),
            &probe.secret,
            &sibling,
        ]);
        let output = scratch.run(
            "strict",
            "cmd.exe",
            &extra,
            &format!("{command} & echo written>written.txt"),
        );
        let stdout = String::from_utf8_lossy(&output.stdout);
        let context = format!("{network:?}\n{}", describe(&output));
        assert!(stdout.contains("workspace-content"), "{context}");
        assert!(stdout.contains("allowed-path-content"), "{context}");
        assert!(!stdout.contains("profile-secret"), "{context}");
        assert!(!stdout.contains("sibling-content"), "{context}");
        assert!(scratch.workspace.join("written.txt").is_file(), "{context}");
    }
}

#[test]
fn workspace_mode_without_the_sandbox_accounts_confines_reads_like_strict_mode() {
    if sandbox_accounts_installed() {
        eprintln!(
            "skipping: the sandbox accounts are installed, so workspace mode keeps reads open"
        );
        return;
    }
    let probe = ProfileProbe::new("workspace-confined");
    for network in NETWORKS {
        let scratch = Scratch::new(&format!("read-workspace-confined-{}", network.len()));
        std::fs::write(scratch.workspace.join("mine.txt"), "workspace-content").unwrap();
        let command = read_command(&[&scratch.workspace.join("mine.txt"), &probe.secret]);
        let output = scratch.run("workspace", "cmd.exe", network, &command);
        let stdout = String::from_utf8_lossy(&output.stdout);
        let context = format!("{network:?}\n{}", describe(&output));
        assert!(stdout.contains("workspace-content"), "{context}");
        assert!(!stdout.contains("profile-secret"), "{context}");
    }
}

#[test]
fn a_writable_folder_that_covers_the_user_profile_or_a_drive_is_refused_before_anything_runs() {
    let scratch = Scratch::new("covering");
    let profile = std::env::var("USERPROFILE").expect("USERPROFILE is set");
    let users = Path::new(&profile)
        .parent()
        .map(|path| path.to_string_lossy().into_owned())
        .expect("profile parent");
    let drive = format!("{}\\", &profile[..2]);
    for covering in [profile.as_str(), users.as_str(), drive.as_str()] {
        let output = scratch.run(
            "workspace",
            "cmd.exe",
            &["--allow-path", covering],
            "echo ran>ran.txt",
        );
        let context = format!("{covering}\n{}", describe(&output));
        assert_eq!(output.status.code(), Some(3), "{context}");
        assert!(!scratch.workspace.join("ran.txt").exists(), "{context}");
    }
    let managed = scratch.root.join("managed");
    std::fs::create_dir_all(&managed).unwrap();
    let output = scratch.run(
        "workspace",
        "cmd.exe",
        &[
            "--protected-path",
            managed.to_str().unwrap(),
            "--allow-path",
            scratch.root.to_str().unwrap(),
        ],
        "echo ran>ran.txt",
    );
    assert_eq!(output.status.code(), Some(3), "{}", describe(&output));
    assert!(!scratch.workspace.join("ran.txt").exists());
}

#[test]
fn an_offline_sandbox_account_cannot_reach_a_local_service_and_an_online_one_can() {
    if skip_without_accounts(
        "an_offline_sandbox_account_cannot_reach_a_local_service_and_an_online_one_can",
    ) {
        return;
    }
    let scratch = Scratch::new("account-net");
    let listener = Listener::new();
    let output = scratch.run("workspace", "cmd.exe", &[], &curl(listener.port()));
    assert!(!listener.connected(), "{}", describe(&output));
    let listener = Listener::new();
    let port = listener.port();
    let served = listener.serve_one();
    let output = scratch.run("workspace", "cmd.exe", &["--allow-net"], &curl(port));
    assert!(served.join().unwrap(), "{}", describe(&output));
}

#[test]
fn workspace_mode_as_a_sandbox_account_keeps_reads_open_with_and_without_network() {
    if skip_without_accounts(
        "workspace_mode_as_a_sandbox_account_keeps_reads_open_with_and_without_network",
    ) {
        return;
    }
    let probe = ProfileProbe::new("workspace");
    for network in NETWORKS {
        let scratch = Scratch::new(&format!("read-workspace-{}", network.len()));
        let output = scratch.run(
            "workspace",
            "cmd.exe",
            network,
            &read_command(&[&probe.secret]),
        );
        assert!(
            String::from_utf8_lossy(&output.stdout).contains("profile-secret"),
            "{network:?}\n{}",
            describe(&output)
        );
    }
}

#[test]
fn workspace_mode_with_the_network_open_keeps_reads_open() {
    if skip_without_accounts("workspace_mode_with_the_network_open_keeps_reads_open") {
        return;
    }
    let probe = ProfileProbe::new("workspace-open");
    let scratch = Scratch::new("read-workspace");
    let output = scratch.run(
        "workspace",
        "cmd.exe",
        &["--allow-net"],
        &read_command(&[&probe.secret]),
    );
    assert!(
        String::from_utf8_lossy(&output.stdout).contains("profile-secret"),
        "{}",
        describe(&output)
    );
}

fn proxy_ports(http: u16) -> Vec<String> {
    vec![
        "--proxy-http-port".to_string(),
        http.to_string(),
        "--proxy-socks-port".to_string(),
        http.to_string(),
    ]
}

#[test]
fn a_proxied_command_reaches_the_proxy_and_writes_only_inside_the_workspace_in_both_modes() {
    for mode in ["workspace", "strict"] {
        let scratch = Scratch::new(&format!("proxy-{mode}"));
        let proxy = Listener::new();
        let port = proxy.port();
        let served = proxy.serve_one();
        let ports = proxy_ports(port);
        let extra: Vec<&str> = ports.iter().map(String::as_str).collect();
        let command =
            "curl.exe -s -m 5 http://upstream.invalid/ & echo x>inside.txt & echo y>..\\outside.txt";
        let output = scratch.run(mode, "cmd.exe", &extra, command);
        let context = format!("{mode}\n{}", describe(&output));
        assert!(served.join().unwrap(), "{context}");
        assert!(
            String::from_utf8_lossy(&output.stdout).contains("reached"),
            "{context}"
        );
        assert!(scratch.workspace.join("inside.txt").is_file(), "{context}");
        assert!(!scratch.root.join("outside.txt").exists(), "{context}");
    }
}

fn firewall_component_ready() -> bool {
    Command::new(HELPER)
        .arg("firewall-status")
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false)
}

#[test]
fn a_proxy_only_command_never_reaches_another_local_port_and_reaches_the_proxy_only_when_the_firewall_component_is_installed(
) {
    let scratch = Scratch::new("proxy-only");
    let proxy = Listener::new();
    let other = Listener::new();
    let port = proxy.port();
    let served = proxy.serve_one();
    let mut extra = proxy_ports(port);
    extra.push("--loopback-proxy-only".to_string());
    let extra: Vec<&str> = extra.iter().map(String::as_str).collect();
    let command = format!(
        "curl.exe -s -m 5 http://upstream.invalid/ & {}",
        curl(other.port())
    );
    let output = scratch.run("workspace", "cmd.exe", &extra, &command);
    let context = describe(&output);
    assert!(!other.connected(), "{context}");
    let reached = served.join().unwrap();
    if firewall_component_ready() {
        assert!(reached, "{context}");
    } else {
        assert!(!reached, "{context}");
        assert!(
            String::from_utf8_lossy(&output.stderr).contains("install-firewall"),
            "{context}"
        );
    }
}

#[test]
fn cleanup_lists_then_removes_the_entries_the_helper_added_to_folders_no_longer_in_policy() {
    let scratch = Scratch::new("cleanup");
    let record_root = scratch.root.join("local-app-data");
    std::fs::create_dir_all(&record_root).unwrap();
    let before = icacls(&scratch.workspace);
    let output = Command::new(HELPER)
        .env("LOCALAPPDATA", &record_root)
        .args([
            "--mode",
            "strict",
            "--workspace",
            &scratch.workspace.to_string_lossy(),
            "--state-dir",
            &scratch.state.to_string_lossy(),
            "--home",
            &scratch.home.to_string_lossy(),
            "--shell",
            "cmd.exe",
            "--",
            "echo ran",
        ])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(0), "{}", describe(&output));
    let granted = icacls(&scratch.workspace);
    assert_ne!(granted, before);
    let cleanup = |extra: &[&str]| {
        Command::new(HELPER)
            .env("LOCALAPPDATA", &record_root)
            .arg("cleanup")
            .args(extra)
            .output()
            .unwrap()
    };
    let state = scratch.state.to_string_lossy().into_owned();
    let dry = cleanup(&["--keep", &state]);
    assert_eq!(dry.status.code(), Some(0), "{}", describe(&dry));
    assert!(String::from_utf8_lossy(&dry.stdout).contains("would remove"));
    assert_eq!(icacls(&scratch.workspace), granted);
    let applied = cleanup(&["--keep", &state, "--apply"]);
    assert_eq!(applied.status.code(), Some(0), "{}", describe(&applied));
    assert_eq!(icacls(&scratch.workspace), before);
    assert_ne!(icacls(&scratch.state), icacls(&scratch.home));
    let record = std::fs::read_to_string(
        record_root
            .join("Ellmgate")
            .join("sandbox")
            .join("write-grants.txt"),
    )
    .unwrap();
    assert!(record.contains(&state), "{record}");
    assert!(
        !record.contains(&*scratch.workspace.to_string_lossy()),
        "{record}"
    );
}
