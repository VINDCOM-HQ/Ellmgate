use super::super::super::{EgressPlan, proxy_env};
use super::*;
use std::process::Command;

const REQUIRE_LINUX: &str = "ELLMGATE_REQUIRE_LINUX_SANDBOX_TESTS";
const REQUIRE_FIREJAIL: &str = "ELLMGATE_REQUIRE_FIREJAIL_TESTS";

fn required(variable: &str) -> bool {
    std::env::var(variable).is_ok_and(|value| value == "1")
}

fn installed(tool: &str) -> Option<String> {
    ["/usr/bin", "/usr/local/bin"]
        .iter()
        .map(|dir| format!("{dir}/{tool}"))
        .find(|path| std::path::Path::new(path).is_file())
}

fn ready(tool: &str, variable: &str) -> Option<(String, String)> {
    let helper = built_binary();
    let backend = installed(tool);
    let strict = required(variable);
    assert!(
        (helper.is_some() && backend.is_some()) || !strict,
        "{variable}=1 but {tool} or ellmgate-netproxy is missing"
    );
    helper.zip(backend)
}

fn serve_http(listener: std::net::TcpListener, body: &'static str) -> u16 {
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut request = [0u8; 2048];
            let _ = stream.read(&mut request);
            let _ = stream.write_all(
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .as_bytes(),
            );
        }
    });
    port
}

fn private_address() -> Option<std::net::IpAddr> {
    let probe = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    probe.connect("192.0.2.1:9").ok()?;
    let ip = probe.local_addr().ok()?.ip();
    (!ip.is_loopback() && !ip.is_unspecified()).then_some(ip)
}

fn policy(allow_local_services: bool) -> Value {
    serde_json::json!({
        "enabled": true,
        "mode": "blocklist",
        "blockedDomains": ["facebook.com"],
        "allowedDomains": [],
        "enforcement": "enforce",
        "allowLocalServices": allow_local_services
    })
}

fn script(private: &str, local_port: u16) -> String {
    format!(
        "echo net=$ELLMGATE_SANDBOX_NET; \
         curl -s -m 5 -o /dev/null -w 'allowed=%{{http_code}}\\n' http://{private}/; \
         curl -s -m 5 -o /dev/null -w 'socks=%{{http_code}}\\n' --proxy \"$ALL_PROXY\" http://{private}/; \
         curl -s -m 5 -o /dev/null -w 'blocked=%{{http_connect}}\\n' https://www.facebook.com/; \
         curl -s -m 3 --noproxy '*' -o /dev/null http://{private}/; echo direct_private=$?; \
         curl -s -m 3 --noproxy '*' -o /dev/null https://example.com/; echo direct_public=$?; \
         python3 -c \"import urllib.request as u\ntry:\n    u.build_opener(u.ProxyHandler({{}})).open('http://{private}/', timeout=3)\n    print('python_direct=reached')\nexcept OSError as error:\n    print('python_direct=blocked', error)\"; \
         curl -s -m 5 --noproxy '' -x \"$HTTP_PROXY\" -o /dev/null -w 'relay=%{{http_code}}\\n' http://127.0.0.1:{local_port}/; \
         curl -s -m 3 --noproxy '*' -o /dev/null http://127.0.0.1:{local_port}/; echo direct_loopback=$?; \
         python3 -c \"import socket; s=socket.socket(); s.bind(('127.0.0.1', 0)); s.listen(); c=socket.create_connection(s.getsockname(), timeout=3); print('inner_loopback=ok')\""
    )
}

struct Run {
    stdout: String,
    events: Vec<EgressEvent>,
}

fn run_confined(
    helper: &str,
    allow_local_services: bool,
    base: SocketBase,
    argv: impl Fn(&str, &str, &ProxyInfo) -> Result<(String, Vec<String>), String>,
) -> Option<Run> {
    let Some(private) = private_address() else {
        assert!(
            !required(REQUIRE_LINUX),
            "the test host has no non-loopback address to serve the allowed host from"
        );
        return None;
    };
    let private_port = serve_http(
        std::net::TcpListener::bind((private, 0)).unwrap(),
        "private-ok",
    );
    let local_port = serve_http(
        std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap(),
        "local-ok",
    );
    let policy = policy(allow_local_services);
    let mut handle = start_with_socket_base(
        helper,
        &ProxyRequest {
            allow_hosts: &[],
            web_policy: Some(&policy),
            want_unix: true,
            refuse_loopback: !allow_local_services,
            internet_only: false,
        },
        base,
    )
    .expect("the web policy proxy should start with its bridge sockets");
    assert!(handle.info.bridge.is_some());
    let workspace = std::env::temp_dir().join(format!("ellmgate-linux-egress-{}", unique_suffix()));
    std::fs::create_dir_all(&workspace).unwrap();
    let workspace = workspace.to_string_lossy().to_string();
    let (bin, args) = argv(
        &workspace,
        &script(&format!("{private}:{private_port}"), local_port),
        &handle.info,
    )
    .expect("the sandbox argv should build");
    let env = proxy_env(
        Some(&spec("workspace", true, &[])),
        Some(&handle.info),
        EgressPlan::WebProxyConfined,
    );
    let output = Command::new(bin).args(&args).envs(env).output().unwrap();
    let _ = std::fs::remove_dir_all(&workspace);
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    assert!(
        output.status.success(),
        "stdout: {stdout}\nstderr: {stderr}"
    );
    Some(Run {
        stdout,
        events: handle.web_egress_events(),
    })
}

fn home() -> String {
    std::env::var("HOME").unwrap_or_else(|_| "/root".to_string())
}

fn private_root_in(workspace: &str) -> String {
    let root = format!("{workspace}/private-root");
    std::fs::create_dir_all(&root).expect("a per-user root inside the test workspace");
    root
}

fn assert_confined(run: &Run, allow_local_services: bool) {
    let stdout = &run.stdout;
    for expected in [
        "net=proxy",
        "allowed=200",
        "socks=200",
        "blocked=403",
        "direct_private=7",
        "python_direct=blocked",
        "direct_loopback=7",
        "inner_loopback=ok",
    ] {
        assert!(
            stdout.contains(expected),
            "{expected} missing from {stdout}"
        );
    }
    assert!(!stdout.contains("direct_public=0"), "{stdout}");
    let relay = if allow_local_services {
        "relay=200"
    } else {
        "relay=403"
    };
    assert!(stdout.contains(relay), "{relay} missing from {stdout}");
    assert!(
        run.events.contains(
            &EgressEvent::blocked("www.facebook.com")
                .with_detail(Denial::of(WebEgressDetail::Policy))
        ),
        "{:?}",
        run.events
    );
}

fn bwrap_argv(
    workspace: &str,
    command: &str,
    info: &ProxyInfo,
) -> Result<(String, Vec<String>), String> {
    let private_root = private_root_in(workspace);
    super::super::super::linux::build_argv(&super::super::super::AdapterRequest {
        private_root: &private_root,
        spec: &spec("workspace", true, &[]),
        workspace,
        state_dir: workspace,
        home: &home(),
        cwd: workspace,
        shell: "/bin/sh",
        command,
        proxy: Some(info),
    })
}

#[test]
fn bwrap_confines_a_web_policy_command_to_the_proxy_with_local_services_on() {
    let Some((helper, _)) = ready("bwrap", REQUIRE_LINUX) else {
        return;
    };
    if let Some(run) = run_confined(&helper, true, socket_base, bwrap_argv) {
        assert_confined(&run, true);
    }
}

#[test]
fn bwrap_confines_a_web_policy_command_to_the_proxy_with_local_services_off() {
    let Some((helper, _)) = ready("bwrap", REQUIRE_LINUX) else {
        return;
    };
    if let Some(run) = run_confined(&helper, false, socket_base, bwrap_argv) {
        assert_confined(&run, false);
    }
}

#[test]
fn firejail_confines_a_web_policy_command_to_the_proxy() {
    let Some((helper, firejail)) = ready("firejail", REQUIRE_FIREJAIL) else {
        return;
    };
    for allow_local_services in [true, false] {
        let argv = |workspace: &str, command: &str, info: &ProxyInfo| {
            let private_root = private_root_in(workspace);
            super::super::super::linux::build_firejail_argv(
                &firejail,
                &super::super::super::AdapterRequest {
                    private_root: &private_root,
                    spec: &spec("workspace", true, &[]),
                    workspace,
                    state_dir: workspace,
                    home: &home(),
                    cwd: workspace,
                    shell: "/bin/sh",
                    command,
                    proxy: Some(info),
                },
            )
        };
        if let Some(run) = run_confined(&helper, allow_local_services, firejail_socket_base, argv) {
            assert_confined(&run, allow_local_services);
        }
    }
}

#[test]
fn the_bridge_refuses_to_run_a_command_that_still_has_a_network_route() {
    let Some((helper, _)) = ready("bwrap", REQUIRE_LINUX) else {
        return;
    };
    if private_address().is_none() {
        return;
    }
    let dir = std::env::temp_dir().join(format!("ellmgate-bridge-open-{}", unique_suffix()));
    std::fs::create_dir_all(&dir).unwrap();
    let socket = dir.join("http.sock");
    let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
    let marker = dir.join("ran");
    let output = Command::new(&helper)
        .args([
            "sandbox-shim",
            "--forward",
            &format!("41999={}", socket.display()),
            "--",
            "/bin/sh",
            "-c",
            &format!("touch {}", marker.display()),
        ])
        .output()
        .unwrap();
    let ran = marker.exists();
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(output.status.code(), Some(125));
    assert!(
        String::from_utf8_lossy(&output.stderr).contains("route"),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(!ran);
}

#[test]
fn a_confined_command_is_refused_when_the_bridge_sockets_are_gone() {
    let Some((helper, _)) = ready("bwrap", REQUIRE_LINUX) else {
        return;
    };
    let policy = policy(true);
    let handle = start_with(
        &helper,
        &ProxyRequest {
            allow_hosts: &[],
            web_policy: Some(&policy),
            want_unix: true,
            refuse_loopback: false,
            internet_only: false,
        },
    )
    .expect("proxy should start");
    let dir = handle.info.bridge.as_ref().map(|b| b.dir.clone()).unwrap();
    for name in [HTTP_SOCKET, SOCKS_SOCKET] {
        std::fs::remove_file(format!("{dir}/{name}")).unwrap();
    }
    let workspace = std::env::temp_dir().join(format!("ellmgate-linux-gone-{}", unique_suffix()));
    std::fs::create_dir_all(&workspace).unwrap();
    let workspace = workspace.to_string_lossy().to_string();
    let marker = format!("{workspace}/ran");
    let (bin, args) = bwrap_argv(&workspace, &format!("touch {marker}"), &handle.info).unwrap();
    let output = Command::new(bin).args(&args).output().unwrap();
    let ran = std::path::Path::new(&marker).exists();
    let _ = std::fs::remove_dir_all(&workspace);
    assert_eq!(
        output.status.code(),
        Some(125),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(!ran);
}

const RUNTIME_SOCKET_DIRS: &str = "ELLMGATE_TEST_RUNTIME_SOCKET_DIRS";

fn runtime_socket_dirs(variable: &str) -> Vec<String> {
    let dirs: Vec<String> = std::env::var(RUNTIME_SOCKET_DIRS)
        .unwrap_or_default()
        .split(':')
        .filter(|dir| dir.starts_with("/run/") && std::path::Path::new(dir).is_dir())
        .map(str::to_string)
        .collect();
    assert!(
        !dirs.is_empty() || !required(variable),
        "{variable}=1 but {RUNTIME_SOCKET_DIRS} names no directory under /run"
    );
    dirs
}

struct RuntimeSockets {
    paths: Vec<String>,
}

impl Drop for RuntimeSockets {
    fn drop(&mut self) {
        for path in &self.paths {
            let _ = std::fs::remove_file(path);
        }
    }
}

fn serve_runtime_sockets(dirs: &[String]) -> RuntimeSockets {
    let paths: Vec<String> = dirs
        .iter()
        .map(|dir| format!("{dir}/ellmgate-relay-{}.sock", unique_suffix()))
        .collect();
    for path in &paths {
        let listener = std::os::unix::net::UnixListener::bind(path).unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let _ = stream.write_all(b"relay");
            }
        });
        let mut outside = std::os::unix::net::UnixStream::connect(path).unwrap();
        let mut greeting = [0u8; 5];
        outside.read_exact(&mut greeting).unwrap();
        assert_eq!(&greeting, b"relay");
    }
    RuntimeSockets { paths }
}

fn unix_probe(paths: &[String]) -> String {
    let quoted: Vec<String> = paths.iter().map(|path| format!("'{path}'")).collect();
    format!(
        "python3 -c \"import socket, sys\nfor p in sys.argv[1:]:\n    s = socket.socket(socket.AF_UNIX)\n    s.settimeout(3)\n    try:\n        s.connect(p)\n        print('reached', p)\n    except OSError as error:\n        print('hidden', p, type(error).__name__)\" {}",
        quoted.join(" ")
    )
}

fn assert_runtime_sockets_hidden(
    backend: &str,
    sockets: &RuntimeSockets,
    argv: impl Fn(&SandboxSpec, &str, &str) -> Result<(String, Vec<String>), String>,
) {
    for tier in [spec("workspace", true, &[]), spec("strict", false, &[])] {
        let scratch = ellmgate_safe_remove::ScratchDir::new_in(
            std::path::Path::new(&home()),
            "ellmgate-linux-unix",
        )
        .expect("a private workspace under HOME");
        let workspace = scratch.path().to_string_lossy().to_string();
        let (bin, args) = argv(&tier, &workspace, &unix_probe(&sockets.paths))
            .expect("the sandbox argv should build");
        let output = Command::new(bin).args(&args).output().unwrap();
        drop(scratch);
        let stdout = String::from_utf8_lossy(&output.stdout).to_string();
        let stderr = String::from_utf8_lossy(&output.stderr).to_string();
        assert!(
            output.status.success(),
            "{backend} {}: stdout: {stdout}\nstderr: {stderr}",
            tier.mode
        );
        for path in &sockets.paths {
            assert!(
                stdout.contains(&format!("hidden {path}")),
                "{backend} {} left {path} reachable: {stdout}",
                tier.mode
            );
        }
        assert!(!stdout.contains("reached"), "{backend}: {stdout}");
    }
}

#[test]
fn firejail_hides_runtime_unix_sockets_such_as_a_docker_style_relay() {
    let Some(firejail) = installed("firejail") else {
        assert!(
            !required(REQUIRE_FIREJAIL),
            "{REQUIRE_FIREJAIL}=1 but firejail is missing"
        );
        return;
    };
    let dirs = runtime_socket_dirs(REQUIRE_FIREJAIL);
    if dirs.is_empty() {
        return;
    }
    let sockets = serve_runtime_sockets(&dirs);
    assert_runtime_sockets_hidden("firejail", &sockets, |tier, workspace, command| {
        let private_root = private_root_in(workspace);
        super::super::super::linux::build_firejail_argv(
            &firejail,
            &super::super::super::AdapterRequest {
                private_root: &private_root,
                spec: tier,
                workspace,
                state_dir: workspace,
                home: &home(),
                cwd: workspace,
                shell: "/bin/sh",
                command,
                proxy: None,
            },
        )
    });
}

#[test]
fn bwrap_hides_runtime_unix_sockets_such_as_a_docker_style_relay() {
    if installed("bwrap").is_none() {
        assert!(
            !required(REQUIRE_LINUX),
            "{REQUIRE_LINUX}=1 but bwrap is missing"
        );
        return;
    }
    let dirs = runtime_socket_dirs(REQUIRE_LINUX);
    if dirs.is_empty() {
        return;
    }
    let sockets = serve_runtime_sockets(&dirs);
    assert_runtime_sockets_hidden("bwrap", &sockets, |tier, workspace, command| {
        let private_root = private_root_in(workspace);
        super::super::super::linux::build_argv(&super::super::super::AdapterRequest {
            private_root: &private_root,
            spec: tier,
            workspace,
            state_dir: workspace,
            home: &home(),
            cwd: workspace,
            shell: "/bin/sh",
            command,
            proxy: None,
        })
    });
}

fn internet_only_script(private: &str, local_port: u16) -> String {
    format!(
        "echo net=$ELLMGATE_SANDBOX_NET; \
         curl -s -m 5 -o /dev/null -w 'private=%{{http_code}}\n' http://{private}/; \
         curl -s -m 5 -o /dev/null -w 'tunnel=%{{http_code}}\n' -p http://{private}/; \
         curl -s -m 5 --noproxy '' -x \"$HTTP_PROXY\" -o /dev/null -w 'relay=%{{http_code}}\n' http://127.0.0.1:{local_port}/; \
         curl -s -m 3 --noproxy '*' -o /dev/null http://{private}/; echo direct_private=$?; \
         curl -s -m 3 --noproxy '*' -o /dev/null http://127.0.0.1:{local_port}/; echo direct_loopback=$?"
    )
}

#[test]
fn bwrap_keeps_a_strict_command_with_the_network_open_to_the_internet() {
    let Some((helper, _)) = ready("bwrap", REQUIRE_LINUX) else {
        return;
    };
    let Some(private) = private_address() else {
        assert!(
            !required(REQUIRE_LINUX),
            "the test host has no non-loopback address to serve a private host from"
        );
        return;
    };
    let private_port = serve_http(
        std::net::TcpListener::bind((private, 0)).unwrap(),
        "private-ok",
    );
    let local_port = serve_http(
        std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap(),
        "local-ok",
    );
    let handle = start_with(
        &helper,
        &ProxyRequest {
            allow_hosts: &[],
            web_policy: None,
            want_unix: true,
            refuse_loopback: false,
            internet_only: true,
        },
    )
    .expect("the internet-only proxy should start with its bridge sockets");
    assert_eq!(handle.info.scope, ProxyScope::InternetOnly);
    assert!(!handle.info.reach_local_services);
    let scratch = ellmgate_safe_remove::ScratchDir::new_in(
        std::path::Path::new(&home()),
        "ellmgate-strict-net",
    )
    .expect("a private workspace under HOME");
    let workspace = scratch.path().to_string_lossy().to_string();
    let strict = spec("strict", true, &[]);
    let private_root = private_root_in(&workspace);
    let (bin, args) =
        super::super::super::linux::build_argv(&super::super::super::AdapterRequest {
            private_root: &private_root,
            spec: &strict,
            workspace: &workspace,
            state_dir: &workspace,
            home: &home(),
            cwd: &workspace,
            shell: "/bin/sh",
            command: &internet_only_script(&format!("{private}:{private_port}"), local_port),
            proxy: Some(&handle.info),
        })
        .expect("the sandbox argv should build");
    let env = proxy_env(
        Some(&strict),
        Some(&handle.info),
        EgressPlan::InternetOnlyProxy,
    );
    let output = Command::new(bin).args(&args).envs(env).output().unwrap();
    drop(scratch);
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    assert!(
        output.status.success(),
        "stdout: {stdout}\nstderr: {stderr}"
    );
    for expected in [
        "net=proxy",
        "private=403",
        "relay=403",
        "direct_private=7",
        "direct_loopback=7",
    ] {
        assert!(
            stdout.contains(expected),
            "{expected} missing from {stdout}"
        );
    }
    assert!(!stdout.contains("tunnel=200"), "{stdout}");
}
