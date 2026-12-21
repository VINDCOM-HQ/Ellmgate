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
    crate::dev_dotenv::load_development_dotenv();
    let bind_addr = std::env::var(BIND_ADDR_ENV).unwrap_or_else(|_| DEFAULT_BIND_ADDR.to_owned());
    match crate::inbound_tls::listener_files_from_env() {
        Ok((None, None)) => exit_code(&bind_addr),
        Ok((Some(_), Some(_))) => {
            let name = match std::env::var(crate::inbound_tls::HEALTH_SERVER_NAME) {
                Ok(name) => name,
                Err(std::env::VarError::NotPresent) => "localhost".to_owned(),
                Err(_) => return 1,
            };
            let ca_file = std::env::var_os(crate::inbound_tls::HEALTH_CA_FILE)
                .filter(|path| !path.is_empty())
                .map(std::path::PathBuf::from);
            match probe_tls(&bind_addr, &name, ca_file.as_deref()) {
                Ok(true) => 0,
                _ => 1,
            }
        }
        _ => 1,
    }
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

fn connect(bind_addr: &str) -> io::Result<TcpStream> {
    let target = probe_target(bind_addr).ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "GATEWAY_BIND_ADDR is not a socket address",
        )
    })?;
    let stream = TcpStream::connect_timeout(&target, PROBE_TIMEOUT)?;
    stream.set_read_timeout(Some(PROBE_TIMEOUT))?;
    stream.set_write_timeout(Some(PROBE_TIMEOUT))?;
    Ok(stream)
}

pub fn probe(bind_addr: &str) -> io::Result<bool> {
    check_http(connect(bind_addr)?, PROBE_REQUEST)
}

pub(crate) fn probe_tls(
    bind_addr: &str,
    name: &str,
    ca_file: Option<&std::path::Path>,
) -> anyhow::Result<bool> {
    use rustls::pki_types::{CertificateDer, ServerName, pem::PemObject};
    use std::sync::Arc;
    let server_name = ServerName::try_from(name.to_owned())?;
    let target =
        probe_target(bind_addr).ok_or_else(|| anyhow::anyhow!("invalid Gateway health address"))?;
    let host = match name.parse::<Ipv6Addr>() {
        Ok(ip) => format!("[{ip}]"),
        Err(_) => name.to_owned(),
    };
    let request = format!(
        "GET /health HTTP/1.1\r\nHost: {host}:{}\r\nConnection: close\r\n\r\n",
        target.port()
    );
    let mut roots =
        rustls::RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    if let Some(path) = ca_file {
        let before = roots.len();
        for cert in CertificateDer::pem_file_iter(path)? {
            roots.add(cert?)?;
        }
        anyhow::ensure!(roots.len() > before, "empty Gateway health CA file");
    }
    let config = rustls::ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()?
    .with_root_certificates(roots)
    .with_no_client_auth();
    let tls = rustls::ClientConnection::new(Arc::new(config), server_name)?;
    Ok(check_http(
        rustls::StreamOwned::new(tls, connect(bind_addr)?),
        request.as_bytes(),
    )?)
}

fn check_http(mut stream: impl Read + Write, request: &[u8]) -> io::Result<bool> {
    stream.write_all(request)?;
    stream.flush()?;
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
