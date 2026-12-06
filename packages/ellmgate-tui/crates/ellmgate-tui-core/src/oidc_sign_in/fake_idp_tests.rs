use std::collections::VecDeque;
use std::sync::{Arc, Mutex, PoisonError};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

pub const CLIENT_ID: &str = "ellmgate-agent";

#[derive(Clone, Debug)]
pub struct Reply {
    pub status: u16,
    pub body: String,
}

impl Reply {
    pub fn json(status: u16, body: impl Into<String>) -> Self {
        Self {
            status,
            body: body.into(),
        }
    }

    pub fn pending() -> Self {
        Self::json(400, r#"{"error":"authorization_pending"}"#)
    }

    pub fn error(code: &str) -> Self {
        Self::json(400, format!(r#"{{"error":"{code}"}}"#))
    }
}

#[derive(Clone, Debug)]
pub struct Recorded {
    pub method: String,
    pub path: String,
    pub body: String,
}

pub struct Script {
    pub device_endpoint: bool,
    pub device: Reply,
    pub token: VecDeque<Reply>,
}

struct Shared {
    script: Mutex<Script>,
    requests: Mutex<Vec<Recorded>>,
    advertised_issuer: Mutex<Option<String>>,
}

pub struct FakeIdp {
    pub base: String,
    shared: Arc<Shared>,
}

pub fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub fn id_token(claims: &serde_json::Value) -> String {
    format!(
        "{}.{}.sig",
        URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256"}"#),
        URL_SAFE_NO_PAD.encode(claims.to_string().as_bytes())
    )
}

pub fn device_authorization(base: &str, expires_in: u64, interval: u64) -> Reply {
    Reply::json(
        200,
        serde_json::json!({
            "device_code": "dev-code-1",
            "user_code": "WDJB-MJHT",
            "verification_uri": format!("{base}/activate"),
            "verification_uri_complete": format!("{base}/activate?user_code=WDJB-MJHT"),
            "expires_in": expires_in,
            "interval": interval,
        })
        .to_string(),
    )
}

pub fn granted(claims: &serde_json::Value) -> Reply {
    Reply::json(
        200,
        serde_json::json!({
            "access_token": "fake-access-1",
            "refresh_token": "fake-refresh-1",
            "id_token": id_token(claims),
            "token_type": "Bearer",
            "expires_in": 3600,
        })
        .to_string(),
    )
}

pub fn good_claims(base: &str) -> serde_json::Value {
    serde_json::json!({
        "iss": base,
        "aud": CLIENT_ID,
        "sub": "user-1",
        "exp": now_secs() + 3600,
        "auth_time": now_secs(),
    })
}

fn status_text(status: u16) -> &'static str {
    match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        _ => "Error",
    }
}

async fn read_request(stream: &mut TcpStream) -> Option<Recorded> {
    let mut raw = Vec::new();
    let mut buffer = [0u8; 4096];
    loop {
        let read = stream.read(&mut buffer).await.ok()?;
        if read == 0 {
            break;
        }
        raw.extend_from_slice(&buffer[..read]);
        let text = String::from_utf8_lossy(&raw).to_string();
        if let Some((head, rest)) = text.split_once("\r\n\r\n") {
            let length = head
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .and_then(|value| value.trim().parse::<usize>().ok())
                })
                .unwrap_or(0);
            if rest.len() >= length {
                break;
            }
        }
    }
    let text = String::from_utf8_lossy(&raw).to_string();
    let (head, body) = text.split_once("\r\n\r\n")?;
    let mut first = head.lines().next()?.split_whitespace();
    let method = first.next()?.to_string();
    let path = first.next()?.to_string();
    Some(Recorded {
        method,
        path,
        body: body.to_string(),
    })
}

impl FakeIdp {
    pub async fn start(script: Script) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind fake idp");
        let base = format!("http://{}", listener.local_addr().expect("address"));
        let shared = Arc::new(Shared {
            script: Mutex::new(script),
            requests: Mutex::new(Vec::new()),
            advertised_issuer: Mutex::new(None),
        });
        let served = shared.clone();
        let issuer = base.clone();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let Some(request) = read_request(&mut stream).await else {
                    continue;
                };
                let reply = Self::route(&served, &issuer, &request);
                served
                    .requests
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .push(request);
                let response = format!(
                    "HTTP/1.1 {} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    reply.status,
                    status_text(reply.status),
                    reply.body.len(),
                    reply.body
                );
                let _ = stream.write_all(response.as_bytes()).await;
                let _ = stream.shutdown().await;
            }
        });
        Self { base, shared }
    }

    fn route(shared: &Shared, issuer: &str, request: &Recorded) -> Reply {
        let mut script = shared.script.lock().unwrap_or_else(PoisonError::into_inner);
        let advertised = shared
            .advertised_issuer
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
            .unwrap_or_else(|| issuer.to_string());
        match request.path.as_str() {
            "/.well-known/openid-configuration" => {
                let mut document = serde_json::json!({
                    "issuer": advertised,
                    "authorization_endpoint": format!("{issuer}/authorize"),
                    "token_endpoint": format!("{issuer}/token"),
                });
                if script.device_endpoint {
                    document["device_authorization_endpoint"] =
                        serde_json::Value::String(format!("{issuer}/device"));
                }
                Reply::json(200, document.to_string())
            }
            "/device" => script.device.clone(),
            "/token" => script.token.pop_front().unwrap_or_else(Reply::pending),
            _ => Reply::json(404, "{}"),
        }
    }

    pub fn replace_script(&self, device: Reply, token: VecDeque<Reply>) {
        let mut script = self
            .shared
            .script
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        script.device = device;
        script.token = token;
    }

    pub fn advertise_issuer(&self, issuer: &str) {
        *self
            .shared
            .advertised_issuer
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(issuer.to_string());
    }

    pub fn requests(&self, path: &str) -> Vec<Recorded> {
        self.shared
            .requests
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .iter()
            .filter(|request| request.path == path)
            .cloned()
            .collect()
    }
}
