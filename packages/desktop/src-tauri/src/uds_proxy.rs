use std::convert::Infallible;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use http_body_util::{BodyExt, Full, combinators::BoxBody};
use hyper::body::{Bytes, Incoming};
use hyper::header::{AUTHORIZATION, HOST};
use hyper::service::service_fn;
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::TokioIo;

type ProxyBody = BoxBody<Bytes, hyper::Error>;

pub async fn start(
    socket_path: PathBuf,
    secret: String,
    engine_pid: Option<u32>,
) -> std::io::Result<u16> {
    let tls = ellmgate_engine_api::transport_tls::from_env()?;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();

    let socket = Arc::new(socket_path);
    let secret = Arc::new(secret);

    let capacity = Arc::new(tokio::sync::Semaphore::new(128));
    tokio::spawn(async move {
        loop {
            let Ok(permit) = capacity.clone().acquire_owned().await else {
                break;
            };
            let Ok((stream, _addr)) = listener.accept().await else {
                break;
            };
            let tls = tls.clone();
            let socket = socket.clone();
            let secret = secret.clone();
            tokio::spawn(async move {
                let _permit = permit;
                match tls {
                    Some(tls) => {
                        if let Ok(Ok(stream)) = tokio::time::timeout(
                            std::time::Duration::from_secs(5),
                            tls.accept(stream),
                        )
                        .await
                        {
                            serve_stream(stream, socket, secret, engine_pid).await;
                        }
                    }
                    None => serve_stream(stream, socket, secret, engine_pid).await,
                }
            });
        }
    });

    Ok(port)
}

async fn serve_stream<I>(
    stream: I,
    socket: Arc<PathBuf>,
    secret: Arc<String>,
    engine_pid: Option<u32>,
) where
    I: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let service =
        service_fn(move |request| handle(request, socket.clone(), secret.clone(), engine_pid));
    let _ = hyper::server::conn::http1::Builder::new()
        .serve_connection(TokioIo::new(stream), service)
        .await;
}

async fn handle(
    request: Request<Incoming>,
    socket: Arc<PathBuf>,
    secret: Arc<String>,
    engine_pid: Option<u32>,
) -> std::result::Result<Response<ProxyBody>, Infallible> {
    if !host_is_loopback(
        request
            .headers()
            .get(HOST)
            .and_then(|value| value.to_str().ok()),
    ) {
        return Ok(status_response(StatusCode::FORBIDDEN, "origin_forbidden"));
    }
    if !authorized(
        request
            .headers()
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok()),
        &secret,
    ) {
        return Ok(status_response(StatusCode::UNAUTHORIZED, "unauthorized"));
    }

    let (parts, body) = request.into_parts();
    let path_and_query = parts
        .uri
        .path_and_query()
        .map(|value| value.as_str())
        .unwrap_or("/");
    let path_and_query = path_and_query.to_string();

    let collected = body
        .collect()
        .await
        .map(|full| full.to_bytes())
        .unwrap_or_default();

    let mut builder = Request::builder()
        .method(parts.method)
        .uri(path_and_query)
        .header(HOST, "localhost");
    for (name, value) in parts.headers.iter() {
        if name == HOST || name == AUTHORIZATION {
            continue;
        }
        builder = builder.header(name, value);
    }

    let forwarded = match builder.body(Full::new(collected)) {
        Ok(request) => request,
        Err(_) => {
            return Ok(status_response(
                StatusCode::BAD_GATEWAY,
                "engine_unavailable",
            ));
        }
    };

    match forward(socket.as_path(), engine_pid, forwarded).await {
        Some(response) => Ok(response.map(|body| body.boxed())),
        None => Ok(status_response(
            StatusCode::BAD_GATEWAY,
            "engine_unavailable",
        )),
    }
}

pub(crate) async fn connect_checked(
    socket: &Path,
    engine_pid: Option<u32>,
) -> Option<tokio::net::UnixStream> {
    let stream = tokio::net::UnixStream::connect(socket).await.ok()?;
    let peer = stream.peer_cred().ok()?;
    let our_uid = unsafe { libc::geteuid() };
    if !ellmgate_local_storage::user_runtime::peer_allowed(
        peer.uid(),
        peer.pid(),
        our_uid,
        engine_pid,
    ) {
        crate::engine_audit::record(
            ellmgate_engine_api::client_audit::ClientAuditKind::PolicyViolation,
            Some("socket_peer_refused"),
        );
        return None;
    }
    Some(stream)
}

async fn forward(
    socket: &Path,
    engine_pid: Option<u32>,
    request: Request<Full<Bytes>>,
) -> Option<Response<Incoming>> {
    let stream = connect_checked(socket, engine_pid).await?;
    let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(stream))
        .await
        .ok()?;
    tokio::spawn(async move {
        let _ = connection.await;
    });
    sender.send_request(request).await.ok()
}

fn proxy_message(code: &str) -> &'static str {
    match code {
        "origin_forbidden" => "Only local requests are accepted.",
        "unauthorized" => "Authentication is required.",
        _ => "The Ellmgate engine could not be reached.",
    }
}

fn status_response(status: StatusCode, code: &'static str) -> Response<ProxyBody> {
    let envelope =
        ellmgate_engine_api::errors::ErrorResponse::new(code, proxy_message(code), status.as_u16());
    let body = Full::new(Bytes::from(envelope.to_json_bytes()))
        .map_err(|never| match never {})
        .boxed();
    Response::builder()
        .status(status)
        .header(hyper::header::CONTENT_TYPE, "application/json")
        .header(hyper::header::CACHE_CONTROL, "no-store")
        .header(ellmgate_engine_api::errors::ERROR_CODE_HEADER, code)
        .body(body)
        .unwrap_or_else(|_| Response::new(empty_body()))
}

fn empty_body() -> ProxyBody {
    Full::new(Bytes::new())
        .map_err(|never| match never {})
        .boxed()
}

fn host_is_loopback(host: Option<&str>) -> bool {
    let Some(authority) = host else {
        return false;
    };
    let authority = authority.trim();
    let candidate = if let Some(rest) = authority.strip_prefix('[') {
        rest.split(']').next().unwrap_or(rest)
    } else if let Some((head, port)) = authority.rsplit_once(':') {
        if !port.is_empty() && port.bytes().all(|byte| byte.is_ascii_digit()) {
            head
        } else {
            authority
        }
    } else {
        authority
    };
    if candidate.eq_ignore_ascii_case("localhost") {
        return true;
    }
    candidate
        .parse::<IpAddr>()
        .map(|ip| ip.is_loopback())
        .unwrap_or(false)
}

fn authorized(header: Option<&str>, secret: &str) -> bool {
    use base64::Engine as _;
    let expected = format!("ellmgate:{secret}");
    let Some(encoded) = header.and_then(|value| value.strip_prefix("Basic ")) else {
        return false;
    };
    let Ok(decoded) = base64::engine::general_purpose::STANDARD.decode(encoded.trim()) else {
        return false;
    };
    constant_time_eq(&decoded, expected.as_bytes())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine as _;
    use std::io::{Read, Write};
    use std::process::Command;

    fn basic(secret: &str) -> String {
        format!(
            "Basic {}",
            base64::engine::general_purpose::STANDARD.encode(format!("ellmgate:{secret}"))
        )
    }

    #[test]
    fn loopback_hosts() {
        assert!(host_is_loopback(Some("127.0.0.1:5000")));
        assert!(host_is_loopback(Some("localhost")));
        assert!(host_is_loopback(Some("[::1]:80")));
        assert!(!host_is_loopback(Some("evil.com")));
        assert!(!host_is_loopback(Some("192.168.0.4:80")));
        assert!(!host_is_loopback(None));
    }

    #[test]
    fn auth_checks() {
        assert!(authorized(Some(&basic("secret")), "secret"));
        assert!(!authorized(Some(&basic("wrong")), "secret"));
        assert!(!authorized(Some("Bearer x"), "secret"));
        assert!(!authorized(None, "secret"));
    }

    #[tokio::test]
    async fn proxy_forwards_and_streams() {
        let engine = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../ellmgate-engine/target/debug/ellmgate-engine"
        );
        if !std::path::Path::new(engine).exists() {
            eprintln!("skipping: engine binary not built at {engine}");
            return;
        }
        let base = std::env::temp_dir().join(format!("egproxy-{}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        let socket = base.join("engine.sock");
        let data = base.join("data");

        let mut child = Command::new(engine)
            .args(["serve", "--socket", socket.to_str().unwrap()])
            .env("ELLMGATE_TEST_HOME", &data)
            .spawn()
            .unwrap();

        for _ in 0..40 {
            if socket.exists() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }

        let secret = String::from("s3cr3t");
        let port = start(socket.clone(), secret.clone(), Some(child.id()))
            .await
            .unwrap();
        let client = reqwest::Client::new();
        let base_url = format!("http://127.0.0.1:{port}");

        let mut ok = 0u16;
        for _ in 0..40 {
            if let Ok(r) = client
                .get(format!("{base_url}/api/v1/system/health"))
                .header("authorization", basic(&secret))
                .header(
                    crate::engine_handshake::HEADER_NAME,
                    crate::engine_handshake::client_header(),
                )
                .send()
                .await
            {
                ok = r.status().as_u16();
                if ok == 200 {
                    break;
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        assert_eq!(ok, 200, "authed system health through proxy");

        let refused = client
            .get(format!("{base_url}/api/v1/system/health"))
            .header(
                crate::engine_handshake::HEADER_NAME,
                crate::engine_handshake::client_header(),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(refused.status().as_u16(), 401, "no-auth rejected by proxy");
        assert_eq!(
            refused
                .headers()
                .get(ellmgate_engine_api::errors::ERROR_CODE_HEADER)
                .and_then(|value| value.to_str().ok()),
            Some("unauthorized")
        );
        let envelope =
            ellmgate_engine_api::errors::ErrorResponse::decode(&refused.bytes().await.unwrap())
                .expect("the proxy refusal is a house envelope");
        assert_eq!(envelope.code(), "unauthorized");
        assert_eq!(envelope.status(), 401);

        let handshake = format!(
            "{}: {}",
            crate::engine_handshake::HEADER_NAME,
            crate::engine_handshake::client_header()
        );
        let sse = tokio::task::spawn_blocking(move || {
            let mut stream = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
            let request = format!(
                "GET /api/v1/events/all HTTP/1.1\r\nHost: localhost\r\nAuthorization: {}\r\n{handshake}\r\nAccept: text/event-stream\r\n\r\n",
                basic("s3cr3t")
            );
            stream.write_all(request.as_bytes()).unwrap();
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(3)))
                .unwrap();
            let mut buf = [0u8; 512];
            let n = stream.read(&mut buf).unwrap_or(0);
            String::from_utf8_lossy(&buf[..n]).to_string()
        })
        .await
        .unwrap();

        child.kill().ok();
        let _ = child.wait();
        let _ = std::fs::remove_dir_all(&base);

        assert!(
            sse.contains("stream.opened"),
            "SSE streamed through proxy, got: {sse}"
        );
    }

    #[tokio::test]
    async fn a_socket_answered_by_another_process_is_refused() {
        let base = std::env::temp_dir().join(format!("egproxy-peer-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let socket = base.join("engine.sock");
        let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let mut buffer = [0u8; 1024];
                let _ = stream.read(&mut buffer);
                let _ = stream.write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
                );
            }
        });
        let secret = String::from("s3cr3t");
        let not_us = std::process::id().wrapping_add(1);
        let port = start(socket.clone(), secret.clone(), Some(not_us))
            .await
            .unwrap();
        let status = reqwest::Client::new()
            .get(format!("http://127.0.0.1:{port}/config"))
            .header("authorization", basic(&secret))
            .send()
            .await
            .unwrap()
            .status()
            .as_u16();
        let ours = start(socket.clone(), secret.clone(), Some(std::process::id()))
            .await
            .unwrap();
        let accepted = reqwest::Client::new()
            .get(format!("http://127.0.0.1:{ours}/config"))
            .header("authorization", basic(&secret))
            .send()
            .await
            .unwrap()
            .status()
            .as_u16();
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(status, 502);
        assert_eq!(accepted, 200);
    }
}
