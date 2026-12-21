use std::net::Ipv4Addr;
use std::time::Duration;

pub use desktop_oidc::loopback::candidate_ports;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::time::timeout;

const CALLBACK_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const CONNECTION_READ_TIMEOUT: Duration = Duration::from_secs(10);

pub struct Callback {
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
    pub error_description: Option<String>,
}

const SUCCESS_HTML: &str = "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Ellmgate sign-in complete</title><style>:root{color-scheme:light dark}body{font-family:-apple-system,system-ui,Segoe UI,sans-serif;background:#0f172a;color:#f1f5f9;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}.card{background:#1e293b;padding:2.5rem 3rem;border-radius:12px;text-align:center;max-width:420px}h1{margin:0 0 .75rem;font-size:1.5rem}p{margin:0;color:#94a3b8;line-height:1.5}</style></head><body><div class=\"card\"><h1>Sign-in complete</h1><p>You can close this tab and return to Ellmgate.</p></div></body></html>";

const ERROR_HTML: &str = "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Ellmgate sign-in failed</title><style>:root{color-scheme:light dark}body{font-family:-apple-system,system-ui,Segoe UI,sans-serif;background:#0f172a;color:#f1f5f9;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}.card{background:#1e293b;padding:2.5rem 3rem;border-radius:12px;text-align:center;max-width:420px}h1{margin:0 0 .75rem;font-size:1.5rem;color:#f87171}p{margin:0;color:#94a3b8;line-height:1.5}</style></head><body><div class=\"card\"><h1>Sign-in failed</h1><p>Return to Ellmgate and try again.</p></div></body></html>";

pub fn parse_loopback(redirect_uri: &str) -> Result<(u16, String), String> {
    desktop_oidc::loopback::parse_loopback_redirect(redirect_uri)
}

async fn read_request_target(
    stream: &mut (impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin),
) -> Result<String, String> {
    let mut buf = vec![0u8; 8192];
    let mut filled = 0usize;

    loop {
        if filled >= buf.len() {
            return Err("HTTP request header exceeded 8KB".to_string());
        }
        let n = stream
            .read(&mut buf[filled..])
            .await
            .map_err(|e| format!("read failed: {e}"))?;
        if n == 0 {
            break;
        }
        filled += n;
        if buf[..filled].windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }

    let head = std::str::from_utf8(&buf[..filled])
        .map_err(|_| "request header was not valid UTF-8".to_string())?;

    let first_line = head
        .lines()
        .next()
        .ok_or_else(|| "empty HTTP request".to_string())?;

    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let target = parts.next().unwrap_or_default();

    if !method.eq_ignore_ascii_case("GET") {
        return Err(format!("unexpected method: {method}"));
    }

    Ok(target.to_string())
}

fn parse_callback_params(target: &str) -> Callback {
    let query = match target.find('?') {
        Some(idx) => &target[idx + 1..],
        None => "",
    };

    let mut code = None;
    let mut state = None;
    let mut error = None;
    let mut error_description = None;

    for pair in query.split('&') {
        let mut it = pair.splitn(2, '=');
        let key = it.next().unwrap_or("");
        let raw = it.next().unwrap_or("");
        let value = url_lite::percent_decode(raw);
        match key {
            "code" => code = Some(value),
            "state" => state = Some(value),
            "error" => error = Some(value),
            "error_description" => error_description = Some(value),
            _ => {}
        }
    }

    Callback {
        code,
        state,
        error,
        error_description,
    }
}

pub const PORTS_BUSY: &str = "Every local sign-in port (19284 to 19286) is in use. Close other Ellmgate sign-ins and try again, or set ELLMGATE_SSO_FLOW=device.";

pub struct BoundCallback {
    listener: TcpListener,
    tls: Option<ellmgate_engine_api::transport_tls::TlsAcceptor>,
    pub redirect_uri: String,
    expected_path: String,
}

pub fn redirect_on_port(redirect_uri: &str, port: u16) -> Result<String, String> {
    desktop_oidc::loopback::loopback_redirect(redirect_uri, port)
}

pub async fn bind_callback_on(redirect_uri: &str, ports: &[u16]) -> Result<BoundCallback, String> {
    let tls = ellmgate_engine_api::transport_tls::from_env().map_err(|error| error.to_string())?;
    let (_port, expected_path) = parse_loopback(redirect_uri)?;
    for candidate in ports {
        let Ok(listener) = TcpListener::bind((Ipv4Addr::LOCALHOST, *candidate)).await else {
            continue;
        };
        let port = listener
            .local_addr()
            .map(|address| address.port())
            .map_err(|_| String::from(PORTS_BUSY))?;
        return Ok(BoundCallback {
            listener,
            tls,
            redirect_uri: redirect_on_port(redirect_uri, port)?,
            expected_path,
        });
    }
    Err(String::from(PORTS_BUSY))
}

pub async fn wait_for_callback(bound: BoundCallback) -> Result<Callback, String> {
    let BoundCallback {
        listener,
        tls,
        expected_path,
        ..
    } = bound;
    let result = timeout(CALLBACK_TIMEOUT, async {
        loop {
            let accepted = listener.accept().await;
            let stream = match accepted {
                Ok((stream, _addr)) => stream,
                Err(_) => continue,
            };

            let Ok(mut stream) =
                ellmgate_engine_api::transport_tls::accept(stream, tls.as_ref()).await
            else {
                continue;
            };
            let target =
                match timeout(CONNECTION_READ_TIMEOUT, read_request_target(&mut stream)).await {
                    Ok(Ok(target)) => target,
                    _ => continue,
                };

            let target_path = target.split('?').next().unwrap_or("");
            if !target_path.is_empty() && !expected_path.is_empty() && target_path != expected_path
            {
                let _ = write_html(&mut stream, 404, "not found").await;
                continue;
            }

            let callback = parse_callback_params(&target);
            let is_success = callback.code.is_some() && callback.error.is_none();
            let body = if is_success { SUCCESS_HTML } else { ERROR_HTML };
            let _ = write_html(&mut stream, 200, body).await;
            return callback;
        }
    })
    .await;

    result.map_err(|_| "sign-in timed out waiting for the callback".to_string())
}

async fn write_html(
    stream: &mut (impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin),
    status: u16,
    body: &str,
) -> std::io::Result<()> {
    let status_text = match status {
        404 => "Not Found",
        _ => "OK",
    };
    let response = format!(
        "HTTP/1.1 {status} {status_text}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {len}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        len = body.len(),
    );
    stream.write_all(response.as_bytes()).await?;
    stream.shutdown().await
}

mod url_lite {
    pub fn percent_decode(input: &str) -> String {
        let bytes = input.as_bytes();
        let mut out = Vec::with_capacity(bytes.len());
        let mut i = 0;
        while i < bytes.len() {
            match bytes[i] {
                b'+' => {
                    out.push(b' ');
                    i += 1;
                }
                b'%' if i + 2 < bytes.len() => {
                    let hi = (bytes[i + 1] as char).to_digit(16);
                    let lo = (bytes[i + 2] as char).to_digit(16);
                    match (hi, lo) {
                        (Some(h), Some(l)) => {
                            out.push((h * 16 + l) as u8);
                            i += 3;
                        }
                        _ => {
                            out.push(bytes[i]);
                            i += 1;
                        }
                    }
                }
                b => {
                    out.push(b);
                    i += 1;
                }
            }
        }
        String::from_utf8_lossy(&out).into_owned()
    }
}

#[cfg(test)]
#[path = "loopback_tests.rs"]
mod tests;
