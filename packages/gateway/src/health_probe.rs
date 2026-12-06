use std::io::{self, Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream};
use std::time::Duration;

pub const HEALTH_PROBE_ARG: &str = "health";

const BIND_ADDR_ENV: &str = "GATEWAY_BIND_ADDR";
const DEFAULT_BIND_ADDR: &str = "0.0.0.0:8787";
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const STATUS_LINE_PREFIX_LEN: usize = 12;
const PROBE_REQUEST: &[u8] =
    b"GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";

pub fn probe_requested() -> bool {
    ellmgate_process_self::arguments_os()
        .first()
        .is_some_and(|argument| argument == HEALTH_PROBE_ARG)
}

pub fn run_probe() -> i32 {
    let bind_addr = std::env::var(BIND_ADDR_ENV).unwrap_or_else(|_| DEFAULT_BIND_ADDR.to_owned());
    exit_code(&bind_addr)
}

pub fn exit_code(bind_addr: &str) -> i32 {
    match probe(bind_addr) {
        Ok(true) => 0,
        Ok(false) | Err(_) => 1,
    }
}

pub fn probe_target(bind_addr: &str) -> Option<SocketAddr> {
    let bound: SocketAddr = bind_addr.parse().ok()?;
    let ip = match bound.ip() {
        IpAddr::V4(address) if address.is_unspecified() => IpAddr::V4(Ipv4Addr::LOCALHOST),
        IpAddr::V6(address) if address.is_unspecified() => IpAddr::V6(Ipv6Addr::LOCALHOST),
        address => address,
    };
    Some(SocketAddr::new(ip, bound.port()))
}

pub fn status_is_success(response: &[u8]) -> bool {
    let Some(status) = response.get(9..STATUS_LINE_PREFIX_LEN) else {
        return false;
    };
    let version_ok = response.starts_with(b"HTTP/1.1 ") || response.starts_with(b"HTTP/1.0 ");
    version_ok && status[0] == b'2' && status[1..].iter().all(u8::is_ascii_digit)
}

pub fn probe(bind_addr: &str) -> io::Result<bool> {
    let target = probe_target(bind_addr).ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "GATEWAY_BIND_ADDR is not a socket address",
        )
    })?;
    let mut stream = TcpStream::connect_timeout(&target, PROBE_TIMEOUT)?;
    stream.set_read_timeout(Some(PROBE_TIMEOUT))?;
    stream.set_write_timeout(Some(PROBE_TIMEOUT))?;
    stream.write_all(PROBE_REQUEST)?;
    let mut head = [0_u8; STATUS_LINE_PREFIX_LEN];
    let mut filled = 0;
    while filled < head.len() {
        let read = stream.read(&mut head[filled..])?;
        if read == 0 {
            break;
        }
        filled += read;
    }
    Ok(status_is_success(&head[..filled]))
}

#[cfg(test)]
#[path = "health_probe_tests.rs"]
mod tests;
