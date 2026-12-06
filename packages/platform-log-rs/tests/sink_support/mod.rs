#![allow(dead_code, clippy::expect_used)]

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use ellmgate_platform_log::ship::{Destination, LogShipper, ProofProvider, ShipperOptions};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tracing_subscriber::layer::SubscriberExt;

#[derive(Debug, Clone)]
pub struct Captured {
    pub head: String,
    pub body: String,
    pub at: Instant,
}

impl Captured {
    pub fn header(&self, name: &str) -> Option<String> {
        let wanted = format!("{}:", name.to_ascii_lowercase());
        self.head.lines().find_map(|line| {
            line.to_ascii_lowercase()
                .starts_with(&wanted)
                .then(|| line[wanted.len()..].trim().to_string())
        })
    }

    pub fn json(&self) -> serde_json::Value {
        serde_json::from_str(&self.body).expect("json body")
    }

    pub fn entries(&self) -> usize {
        self.json()["entries"].as_array().map_or(0, Vec::len)
    }

    pub fn messages(&self) -> Vec<String> {
        self.json()["entries"]
            .as_array()
            .map(|entries| {
                entries
                    .iter()
                    .filter_map(|entry| entry["message"].as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default()
    }
}

#[derive(Debug, Clone)]
pub struct Reply {
    pub status: u16,
    pub headers: Vec<(String, String)>,
}

impl Reply {
    pub fn status(status: u16) -> Self {
        Self {
            status,
            headers: Vec::new(),
        }
    }

    pub fn with(mut self, name: &str, value: &str) -> Self {
        self.headers.push((name.to_string(), value.to_string()));
        self
    }
}

fn content_length(head: &str) -> usize {
    head.lines()
        .find_map(|line| {
            let lower = line.to_ascii_lowercase();
            lower
                .strip_prefix("content-length:")
                .and_then(|value| value.trim().parse().ok())
        })
        .unwrap_or(0)
}

async fn read_request(stream: &mut tokio::net::TcpStream) -> Option<Captured> {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 65_536];
    loop {
        let read = stream.read(&mut chunk).await.ok()?;
        if read == 0 {
            return None;
        }
        buffer.extend_from_slice(&chunk[..read]);
        let Some(split) = buffer.windows(4).position(|window| window == b"\r\n\r\n") else {
            continue;
        };
        let head = String::from_utf8_lossy(&buffer[..split]).to_string();
        let wanted = content_length(&head);
        if buffer.len() - (split + 4) >= wanted {
            let body = String::from_utf8_lossy(&buffer[split + 4..]).to_string();
            return Some(Captured {
                head,
                body,
                at: Instant::now(),
            });
        }
    }
}

pub type Requests = Arc<Mutex<Vec<Captured>>>;

pub async fn mock_server(replies: Vec<Reply>) -> (String, Requests) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let address = listener.local_addr().expect("address");
    let captured = Arc::new(Mutex::new(Vec::new()));
    let sink = captured.clone();
    tokio::spawn(async move {
        let mut index = 0usize;
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                return;
            };
            let Some(request) = read_request(&mut stream).await else {
                continue;
            };
            sink.lock().expect("lock").push(request);
            let reply = replies
                .get(index)
                .cloned()
                .unwrap_or_else(|| Reply::status(202));
            index += 1;
            let extra: String = reply
                .headers
                .iter()
                .map(|(name, value)| format!("{name}: {value}\r\n"))
                .collect();
            let response = format!(
                "HTTP/1.1 {} X\r\n{extra}content-type: application/json\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{{}}",
                reply.status
            );
            let _ = stream.write_all(response.as_bytes()).await;
            let _ = stream.shutdown().await;
        }
    });
    (format!("http://{address}/logs"), captured)
}

pub async fn statuses(statuses: Vec<u16>) -> (String, Requests) {
    mock_server(statuses.into_iter().map(Reply::status).collect()).await
}

pub async fn wait_for(captured: &Requests, count: usize, limit: Duration) {
    let started = Instant::now();
    while started.elapsed() < limit {
        if captured.lock().expect("lock").len() >= count {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

pub fn options(batch_size: usize) -> ShipperOptions {
    ShipperOptions {
        batch_size,
        flush_interval: Duration::from_millis(50),
        request_timeout: Duration::from_secs(2),
        ..ShipperOptions::default()
    }
}

pub fn destination(endpoint: String, proof: Option<ProofProvider>) -> Destination {
    Destination {
        endpoint,
        service: String::from("gateway"),
        client: String::from("gateway/0.1.0; api=1; rev=1"),
        bearer: Arc::new(|| Some(secrecy::SecretString::from("svc-token-123"))),
        proof,
    }
}

pub fn shipper(endpoint: String, batch_size: usize) -> LogShipper {
    let shipper = LogShipper::new(options(batch_size));
    shipper.configure(Some(destination(endpoint, None)));
    shipper
}

pub fn queue_lines(shipper: &LogShipper, count: usize) {
    let subscriber = tracing_subscriber::registry().with(shipper.layer());
    tracing::subscriber::with_default(subscriber, || {
        for index in 0..count {
            tracing::info!(index, "line {index}");
        }
    });
}
