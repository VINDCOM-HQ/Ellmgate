use std::net::Ipv4Addr;
use std::time::Duration;

use desktop_oidc::loopback::{candidate_ports, loopback_redirect, parse_loopback_redirect};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::time::timeout;

const CALLBACK_WAIT: Duration = Duration::from_secs(5 * 60);

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct OauthCallback {
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
}

pub(crate) struct BoundLoopback {
    listener: TcpListener,
    tls: Option<ellmgate_engine_api::transport_tls::TlsAcceptor>,
    path: String,
    pub(crate) redirect_uri: String,
}

const SUCCESS_HTML: &str = r#"<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Ellmgate sign-in complete</title>
<style>
  :root { color-scheme: light dark; }
  body {
    font-family: -apple-system, system-ui, Segoe UI, sans-serif;
    background: #0f172a;
    color: #f1f5f9;
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 100vh;
    margin: 0;
  }
  .card {
    background: #1e293b;
    padding: 2.5rem 3rem;
    border-radius: 12px;
    text-align: center;
    box-shadow: 0 25px 50px -12px rgba(0,0,0,0.5);
    max-width: 420px;
  }
  h1 { margin: 0 0 0.75rem; font-size: 1.5rem; }
  p { margin: 0; color: #94a3b8; line-height: 1.5; }
</style>
</head>
<body>
  <div class="card">
    <h1>Sign-in complete</h1>
    <p>You can close this tab and return to Ellmgate.</p>
  </div>
</body>
</html>
"#;

const ERROR_HTML: &str = r#"<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Ellmgate sign-in failed</title>
<style>
  :root { color-scheme: light dark; }
  body {
    font-family: -apple-system, system-ui, Segoe UI, sans-serif;
    background: #0f172a;
    color: #f1f5f9;
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 100vh;
    margin: 0;
  }
  .card {
    background: #1e293b;
    padding: 2.5rem 3rem;
    border-radius: 12px;
    text-align: center;
    box-shadow: 0 25px 50px -12px rgba(0,0,0,0.5);
    max-width: 420px;
  }
  h1 { margin: 0 0 0.75rem; font-size: 1.5rem; color: #f87171; }
  p { margin: 0; color: #94a3b8; line-height: 1.5; }
</style>
</head>
<body>
  <div class="card">
    <h1>Sign-in failed</h1>
    <p>Return to Ellmgate and try again.</p>
  </div>
</body>
</html>
"#;

const PORTS_BUSY: &str = "Every local sign-in port (19284 to 19286) is in use. Close other Ellmgate sign-ins and try again.";

async fn bind_first_free(redirect_uri: &str, ports: &[u16]) -> Result<BoundLoopback, String> {
    let tls = ellmgate_engine_api::transport_tls::from_env().map_err(|error| error.to_string())?;
    let (_configured, path) = parse_loopback_redirect(redirect_uri)?;
    for candidate in ports {
        let Ok(listener) = TcpListener::bind((Ipv4Addr::LOCALHOST, *candidate)).await else {
            continue;
        };
        let port = listener
            .local_addr()
            .map(|address| address.port())
            .map_err(|_| String::from(PORTS_BUSY))?;
        return Ok(BoundLoopback {
            listener,
            tls,
            path,
            redirect_uri: loopback_redirect(redirect_uri, port)?,
        });
    }
    Err(String::from(PORTS_BUSY))
}

pub(crate) async fn bind(redirect_uri: &str) -> Result<BoundLoopback, String> {
    let (configured, _path) = parse_loopback_redirect(redirect_uri)?;
    bind_first_free(redirect_uri, &candidate_ports(configured)).await
}

pub(crate) async fn wait_for_callback(bound: BoundLoopback) -> Result<OauthCallback, String> {
    timeout(CALLBACK_WAIT, accept_callback(bound))
        .await
        .map_err(|_| String::from("sign_in_timed_out"))
}

async fn accept_callback(bound: BoundLoopback) -> OauthCallback {
    loop {
        let Ok((stream, _addr)) = bound.listener.accept().await else {
            continue;
        };
        let Ok(mut stream) =
            ellmgate_engine_api::transport_tls::accept(stream, bound.tls.as_ref()).await
        else {
            continue;
        };
        let Ok(target) = read_request_target(&mut stream).await else {
            continue;
        };
        let target_path = target.split('?').next().unwrap_or("");
        if !target_path.is_empty() && !bound.path.is_empty() && target_path != bound.path {
            let _ = write_html(&mut stream, 404, "not found").await;
            continue;
        }
        let callback = parse_callback_params(&target);
        let is_success = callback.code.is_some() && callback.error.is_none();
        let body = if is_success { SUCCESS_HTML } else { ERROR_HTML };
        let _ = write_html(&mut stream, 200, body).await;
        return callback;
    }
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

fn parse_callback_params(target: &str) -> OauthCallback {
    let query = match target.find('?') {
        Some(idx) => &target[idx + 1..],
        None => "",
    };

    let mut code = None;
    let mut state = None;
    let mut error = None;

    for pair in query.split('&') {
        let mut it = pair.splitn(2, '=');
        let key = it.next().unwrap_or("");
        let raw = it.next().unwrap_or("");
        let value = url_lite::percent_decode(raw);
        match key {
            "code" => code = Some(value),
            "state" => state = Some(value),
            "error" => error = Some(value),
            _ => {}
        }
    }

    OauthCallback { code, state, error }
}

async fn write_html(
    stream: &mut (impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin),
    status: u16,
    body: &str,
) -> std::io::Result<()> {
    let status_text = match status {
        200 => "OK",
        404 => "Not Found",
        _ => "OK",
    };
    let response = format!(
        "HTTP/1.1 {status} {status_text}\r\n\
         Content-Type: text/html; charset=utf-8\r\n\
         Content-Length: {len}\r\n\
         Cache-Control: no-store\r\n\
         Connection: close\r\n\
         \r\n\
         {body}",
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
mod tests {
    use super::*;

    fn block_on<T>(future: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime")
            .block_on(future)
    }

    async fn held_ports(count: usize) -> Vec<TcpListener> {
        let mut held = Vec::new();
        for _ in 0..count {
            if let Ok(listener) = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await {
                held.push(listener);
            }
        }
        held
    }

    fn port_of(listener: &TcpListener) -> u16 {
        listener
            .local_addr()
            .map(|address| address.port())
            .unwrap_or(0)
    }

    #[test]
    fn binding_moves_to_the_next_free_port_when_the_first_is_busy() -> Result<(), String> {
        block_on(binding_moves_on())
    }

    async fn binding_moves_on() -> Result<(), String> {
        let mut held = held_ports(2).await;
        let released = held.pop().ok_or("no spare port")?;
        let spare = port_of(&released);
        drop(released);
        let busy = port_of(&held[0]);
        let bound = bind_first_free(
            &format!("http://localhost:{busy}/auth/callback"),
            &[busy, spare],
        )
        .await?;
        assert_eq!(
            bound.redirect_uri,
            format!("http://127.0.0.1:{spare}/auth/callback")
        );
        assert_eq!(bound.path, "/auth/callback");
        assert_eq!(
            bound.listener.local_addr().map_err(|e| e.to_string())?.ip(),
            std::net::IpAddr::V4(Ipv4Addr::LOCALHOST)
        );
        Ok(())
    }

    #[test]
    fn binding_fails_when_every_port_is_busy() {
        block_on(binding_fails())
    }

    async fn binding_fails() {
        let held = held_ports(3).await;
        let ports: Vec<u16> = held.iter().map(port_of).collect();
        let result = bind_first_free(
            &format!("http://127.0.0.1:{}/auth/callback", ports[0]),
            &ports,
        )
        .await;
        assert_eq!(result.err(), Some(String::from(PORTS_BUSY)));
        drop(held);
    }

    #[test]
    fn a_redirect_off_the_loopback_interface_is_never_bound() {
        block_on(never_bound())
    }

    async fn never_bound() {
        assert!(
            bind_first_free("http://example.com:19284/auth/callback", &[0])
                .await
                .is_err()
        );
        assert!(
            bind_first_free("https://example.com:19284/auth/callback", &[0])
                .await
                .is_err()
        );
    }

    #[test]
    fn parses_callback_query() {
        let cb = parse_callback_params("/auth/callback?code=ABC&state=XYZ");
        assert_eq!(cb.code.as_deref(), Some("ABC"));
        assert_eq!(cb.state.as_deref(), Some("XYZ"));
        assert!(cb.error.is_none());
    }

    #[test]
    fn parses_error_callback() {
        let cb = parse_callback_params(
            "/auth/callback?error=access_denied&error_description=User+cancelled",
        );
        assert!(cb.code.is_none());
        assert_eq!(cb.error.as_deref(), Some("access_denied"));
    }

    #[test]
    fn the_callback_is_answered_and_returned() {
        block_on(answers_the_callback())
    }

    async fn answers_the_callback() {
        let held = held_ports(1).await;
        let port = port_of(&held[0]);
        drop(held);
        let Ok(bound) = bind(&format!("http://127.0.0.1:{port}/auth/callback")).await else {
            return;
        };
        let address = bound.redirect_uri.replace("http://", "");
        let host = address.split('/').next().unwrap_or_default().to_string();
        let client = tokio::spawn(async move {
            let mut stream = tokio::net::TcpStream::connect(host).await.ok()?;
            stream
                .write_all(b"GET /auth/callback?code=C1&state=S1 HTTP/1.1\r\nHost: x\r\n\r\n")
                .await
                .ok()?;
            let mut reply = String::new();
            stream.read_to_string(&mut reply).await.ok()?;
            Some(reply)
        });
        let callback = wait_for_callback(bound).await;
        assert_eq!(
            callback.as_ref().ok().and_then(|cb| cb.code.as_deref()),
            Some("C1")
        );
        assert_eq!(
            callback.as_ref().ok().and_then(|cb| cb.state.as_deref()),
            Some("S1")
        );
        let reply = client.await.ok().flatten().unwrap_or_default();
        assert!(reply.starts_with("HTTP/1.1 200"));
        assert!(reply.contains("Sign-in complete"));
    }

    #[test]
    fn percent_decode_basic() {
        assert_eq!(url_lite::percent_decode("hello%20world"), "hello world");
        assert_eq!(url_lite::percent_decode("a+b"), "a b");
        assert_eq!(url_lite::percent_decode("a%2Bb"), "a+b");
    }
}
