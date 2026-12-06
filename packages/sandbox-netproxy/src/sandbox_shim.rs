use std::net::{Ipv4Addr, SocketAddr, UdpSocket};
use std::os::unix::fs::FileTypeExt;
use std::os::unix::process::ExitStatusExt;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use anyhow::{anyhow, bail, Context, Result};
use tokio::io::copy_bidirectional;
use tokio::net::{TcpListener, TcpStream, UnixStream};
use tokio::signal::unix::{signal, SignalKind};

pub const SUBCOMMAND: &str = "sandbox-shim";
const EXIT_USAGE: u8 = 2;
const EXIT_BRIDGE_FAILED: u8 = 125;
const MAX_FORWARDS: usize = 4;
const IPV4_PROBE: &str = "192.0.2.1:9";
const IPV6_PROBE: &str = "[2001:db8::1]:9";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Forward {
    pub port: u16,
    pub socket: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShimConfig {
    pub forwards: Vec<Forward>,
    pub command: Vec<String>,
}

fn parse_forward(value: &str) -> Result<Forward> {
    let (port, socket) = value
        .split_once('=')
        .ok_or_else(|| anyhow!("--forward expects PORT=SOCKET_PATH"))?;
    let port: u16 = port
        .parse()
        .context("--forward port must be a number from 1 to 65535")?;
    if port == 0 {
        bail!("--forward port must be non-zero");
    }
    if !socket.starts_with('/') || socket.bytes().any(|b| matches!(b, 0 | b'\r' | b'\n')) {
        bail!("--forward socket path must be absolute and free of control characters");
    }
    Ok(Forward {
        port,
        socket: PathBuf::from(socket),
    })
}

pub fn parse_args(args: &[String]) -> Result<ShimConfig> {
    let mut forwards: Vec<Forward> = Vec::new();
    let mut rest = args.iter();
    loop {
        match rest.next().map(String::as_str) {
            Some("--forward") => {
                let value = rest
                    .next()
                    .ok_or_else(|| anyhow!("--forward needs a value"))?;
                forwards.push(parse_forward(value)?);
            }
            Some("--") => break,
            Some(other) => bail!("unexpected argument: {other}"),
            None => bail!("no command supplied after --"),
        }
    }
    let command: Vec<String> = rest.cloned().collect();
    if forwards.is_empty() {
        bail!("at least one --forward is required");
    }
    if forwards.len() > MAX_FORWARDS {
        bail!("at most {MAX_FORWARDS} --forward values are accepted");
    }
    if command.is_empty() {
        bail!("no command supplied after --");
    }
    Ok(ShimConfig { forwards, command })
}

pub fn run_from_args(args: &[String]) -> ExitCode {
    let config = match parse_args(args) {
        Ok(config) => config,
        Err(error) => {
            eprintln!("ellmgate egress bridge: {error:#}");
            return ExitCode::from(EXIT_USAGE);
        }
    };
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("ellmgate egress bridge: could not start: {error}");
            return ExitCode::from(EXIT_BRIDGE_FAILED);
        }
    };
    match runtime.block_on(run(config)) {
        Ok(code) => ExitCode::from(code),
        Err(error) => {
            eprintln!(
                "ellmgate egress bridge: refusing to run the command because network confinement could not be established: {error:#}"
            );
            ExitCode::from(EXIT_BRIDGE_FAILED)
        }
    }
}

fn has_route(bind: &str, probe: &str) -> bool {
    UdpSocket::bind(bind)
        .and_then(|socket| socket.connect(probe))
        .is_ok()
}

const IPV4_DEVICE_COLUMN: usize = 0;
const IPV6_DEVICE_COLUMN: usize = 9;

fn non_loopback_route(table: &str, device_column: usize) -> Option<String> {
    table
        .lines()
        .filter_map(|line| line.split_whitespace().nth(device_column))
        .find(|device| *device != "lo" && *device != "Iface")
        .map(str::to_string)
}

fn read_route_table(path: &str, required: bool) -> Result<String> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(text),
        Err(error) if !required && error.kind() == std::io::ErrorKind::NotFound => {
            Ok(String::new())
        }
        Err(error) => Err(error).with_context(|| format!("reading {path}")),
    }
}

pub fn verify_isolated_network() -> Result<()> {
    if !cfg!(target_os = "linux") {
        bail!("network confinement checks are only available on Linux");
    }
    if has_route("0.0.0.0:0", IPV4_PROBE) || has_route("[::]:0", IPV6_PROBE) {
        bail!("the command's network namespace has a route off this machine");
    }
    let ipv4 = read_route_table("/proc/self/net/route", true)?;
    if let Some(device) = non_loopback_route(&ipv4, IPV4_DEVICE_COLUMN) {
        bail!("the command's network namespace has an IPv4 route through {device}");
    }
    let ipv6 = read_route_table("/proc/self/net/ipv6_route", false)?;
    if let Some(device) = non_loopback_route(&ipv6, IPV6_DEVICE_COLUMN) {
        bail!("the command's network namespace has an IPv6 route through {device}");
    }
    Ok(())
}

fn require_socket(path: &Path) -> Result<()> {
    let metadata = std::fs::metadata(path)
        .with_context(|| format!("the proxy socket {} is not reachable", path.display()))?;
    if !metadata.file_type().is_socket() {
        bail!("{} is not a socket", path.display());
    }
    Ok(())
}

pub async fn run(config: ShimConfig) -> Result<u8> {
    verify_isolated_network()?;
    let mut relays = Vec::with_capacity(config.forwards.len());
    for forward in &config.forwards {
        require_socket(&forward.socket)?;
        let address = SocketAddr::from((Ipv4Addr::LOCALHOST, forward.port));
        let listener = TcpListener::bind(address)
            .await
            .with_context(|| format!("binding the proxy relay on {address}"))?;
        relays.push(tokio::spawn(relay_loop(listener, forward.socket.clone())));
    }
    let status = run_command(&config.command).await;
    for relay in relays {
        relay.abort();
    }
    status
}

async fn run_command(command: &[String]) -> Result<u8> {
    let (program, args) = command
        .split_first()
        .ok_or_else(|| anyhow!("no command supplied"))?;
    let mut child = tokio::process::Command::new(program)
        .args(args)
        .spawn()
        .with_context(|| format!("starting {program}"))?;
    let mut terminate = signal(SignalKind::terminate()).context("installing a SIGTERM handler")?;
    let mut interrupt = signal(SignalKind::interrupt()).context("installing a SIGINT handler")?;
    let status = tokio::select! {
        status = child.wait() => status?,
        _ = terminate.recv() => {
            let _ = child.start_kill();
            child.wait().await?
        }
        _ = interrupt.recv() => {
            let _ = child.start_kill();
            child.wait().await?
        }
    };
    Ok(exit_code(status))
}

fn exit_code(status: std::process::ExitStatus) -> u8 {
    match (status.code(), status.signal()) {
        (Some(code), _) => (code & 0xff) as u8,
        (None, Some(signal)) => (128 + (signal & 0x7f)) as u8,
        (None, None) => 1,
    }
}

async fn relay_loop(listener: TcpListener, upstream: PathBuf) {
    while let Ok((tcp, _peer)) = listener.accept().await {
        let upstream = upstream.clone();
        tokio::spawn(async move {
            let _ = relay_connection(tcp, &upstream).await;
        });
    }
}

async fn relay_connection(mut tcp: TcpStream, upstream: &Path) -> Result<()> {
    let mut unix = UnixStream::connect(upstream)
        .await
        .with_context(|| format!("connecting to {}", upstream.display()))?;
    copy_bidirectional(&mut tcp, &mut unix).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn parses_every_forward_and_the_command() {
        let config = parse_args(&strings(&[
            "--forward",
            "44889=/run/e/http.sock",
            "--forward",
            "44891=/run/e/socks.sock",
            "--",
            "/bin/sh",
            "-c",
            "echo hi",
        ]))
        .unwrap();
        assert_eq!(
            config.forwards,
            vec![
                Forward {
                    port: 44889,
                    socket: PathBuf::from("/run/e/http.sock")
                },
                Forward {
                    port: 44891,
                    socket: PathBuf::from("/run/e/socks.sock")
                }
            ]
        );
        assert_eq!(config.command, strings(&["/bin/sh", "-c", "echo hi"]));
    }

    #[test]
    fn rejects_bad_invocations() {
        for args in [
            vec!["--", "/bin/true"],
            vec!["--forward", "0=/run/p.sock", "--", "/bin/true"],
            vec!["--forward", "70000=/run/p.sock", "--", "/bin/true"],
            vec!["--forward", "80=relative.sock", "--", "/bin/true"],
            vec!["--forward", "80", "--", "/bin/true"],
            vec!["--forward", "80=/run/p.sock", "--"],
            vec!["--forward", "80=/run/p.sock", "/bin/true"],
            vec!["--forward"],
            vec!["--listen-port", "80", "--", "/bin/true"],
        ] {
            assert!(parse_args(&strings(&args)).is_err(), "{args:?}");
        }
        let many: Vec<String> = (1..=5)
            .flat_map(|port| ["--forward".to_string(), format!("{port}=/run/p.sock")])
            .chain(strings(&["--", "/bin/true"]))
            .collect();
        assert!(parse_args(&many).is_err());
    }

    #[test]
    fn a_route_through_any_device_but_loopback_is_found() {
        let ipv4 =
            "Iface\tDestination\tGateway\nlo\t0000007F\t00000000\neth0\t00000000\t010011AC\n";
        assert_eq!(
            non_loopback_route(ipv4, IPV4_DEVICE_COLUMN).as_deref(),
            Some("eth0")
        );
        let isolated = "Iface\tDestination\tGateway\n";
        assert_eq!(non_loopback_route(isolated, IPV4_DEVICE_COLUMN), None);
        let ipv6 = "00000000000000000000000000000001 80 00000000000000000000000000000000 00 00000000000000000000000000000000 00000000 00000001 00000000 80200001 lo\n\
                    fe800000000000000000000000000000 40 00000000000000000000000000000000 00 00000000000000000000000000000000 00000100 00000001 00000000 00000001 eth0\n";
        assert_eq!(
            non_loopback_route(ipv6, IPV6_DEVICE_COLUMN).as_deref(),
            Some("eth0")
        );
    }

    #[test]
    fn signals_map_to_the_shell_convention() {
        let killed = std::process::ExitStatus::from_raw(9);
        assert_eq!(exit_code(killed), 137);
        let exited = std::process::ExitStatus::from_raw(3 << 8);
        assert_eq!(exit_code(exited), 3);
    }

    #[cfg(not(target_os = "linux"))]
    #[test]
    fn confinement_cannot_be_verified_off_linux() {
        assert!(verify_isolated_network().is_err());
    }

    #[tokio::test]
    async fn the_relay_forwards_bytes_to_the_unix_socket() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::UnixListener;

        let dir = std::env::temp_dir().join(format!("ellmgate-shim-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let socket = dir.join("relay.sock");
        let _ = std::fs::remove_file(&socket);
        let upstream = UnixListener::bind(&socket).unwrap();
        tokio::spawn(async move {
            if let Ok((mut stream, _)) = upstream.accept().await {
                let mut buffer = [0u8; 64];
                if let Ok(read) = stream.read(&mut buffer).await {
                    let upper = buffer[..read].to_ascii_uppercase();
                    let _ = stream.write_all(&upper).await;
                }
            }
        });
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(relay_loop(listener, socket.clone()));

        let mut client = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
            .await
            .unwrap();
        client.write_all(b"hello").await.unwrap();
        let mut echoed = [0u8; 5];
        client.read_exact(&mut echoed).await.unwrap();
        assert_eq!(&echoed, b"HELLO");
        assert!(require_socket(&socket).is_ok());
        assert!(require_socket(&dir).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
