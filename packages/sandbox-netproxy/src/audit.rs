use anyhow::{Context, Result};
use ellmgate_engine_api::netproxy::{
    NetproxyEventKind, NetproxyListeners, NetproxyProto, WebDecisionDetail,
};
use serde::Serialize;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;
use tokio::fs::{File, OpenOptions};
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;

#[derive(Debug, Clone, Serialize)]
pub struct Event {
    pub ts: String,
    pub event: NetproxyEventKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proto: Option<NetproxyProto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<WebDecisionDetail>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", flatten)]
    pub listeners: Option<NetproxyListeners>,
}

impl Event {
    pub fn new(event: NetproxyEventKind) -> Self {
        let ts = OffsetDateTime::now_utc()
            .format(&Rfc3339)
            .unwrap_or_else(|_| String::from("1970-01-01T00:00:00Z"));
        Self {
            ts,
            event,
            host: None,
            port: None,
            proto: None,
            client_id: None,
            reason: None,
            peer: None,
            detail: None,
            category_id: None,
            listeners: None,
        }
    }

    pub fn host(mut self, host: impl Into<String>) -> Self {
        self.host = Some(host.into());
        self
    }

    pub fn port(mut self, port: u16) -> Self {
        self.port = Some(port);
        self
    }

    pub fn proto(mut self, p: NetproxyProto) -> Self {
        self.proto = Some(p);
        self
    }

    pub fn client_id(mut self, id: u64) -> Self {
        self.client_id = Some(id);
        self
    }

    pub fn reason(mut self, r: &'static str) -> Self {
        self.reason = Some(r);
        self
    }

    pub fn peer(mut self, peer: impl Into<String>) -> Self {
        self.peer = Some(peer.into());
        self
    }

    pub fn detail(
        mut self,
        detail: Option<WebDecisionDetail>,
        category_id: Option<String>,
    ) -> Self {
        self.detail = detail;
        self.category_id = category_id;
        self
    }

    pub fn listeners(mut self, listeners: NetproxyListeners) -> Self {
        self.listeners = Some(listeners);
        self
    }
}

#[derive(Clone)]
pub struct AuditLog {
    inner: Arc<Mutex<File>>,
    poisoned: Arc<AtomicBool>,
}

impl AuditLog {
    pub async fn open(path: &Path) -> Result<Self> {
        let f = platform_open(path).await?;
        Ok(Self {
            inner: Arc::new(Mutex::new(f)),
            poisoned: Arc::new(AtomicBool::new(false)),
        })
    }

    pub fn is_poisoned(&self) -> bool {
        self.poisoned.load(Ordering::Relaxed)
    }

    #[cfg(all(test, unix))]
    pub fn from_parts(inner: Arc<Mutex<File>>, poisoned: Arc<AtomicBool>) -> Self {
        Self { inner, poisoned }
    }

    pub async fn emit(&self, evt: Event) {
        let json = match serde_json::to_string(&evt) {
            Ok(s) => s,
            Err(e) => {
                tracing::error!(error = %e, "failed to serialise audit event");
                return;
            }
        };
        tracing::info!(target: "ellmgate_netproxy::audit", "{json}");

        let mut f = self.inner.lock().await;
        let payload = format!("{json}\n");
        if let Err(e) = f.write_all(payload.as_bytes()).await {
            tracing::error!(error = %e, "failed to write audit event to file");
            self.poisoned.store(true, Ordering::Relaxed);
            return;
        }
        if let Err(e) = f.flush().await {
            tracing::error!(error = %e, "failed to flush audit log");
            self.poisoned.store(true, Ordering::Relaxed);
        }
    }
}

#[cfg(unix)]
async fn platform_open(path: &Path) -> Result<File> {
    let mut opts = OpenOptions::new();
    opts.append(true).mode(0o600).custom_flags(libc::O_NOFOLLOW);

    match opts.clone().create_new(true).open(path).await {
        Ok(f) => Ok(f),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => opts
            .create(false)
            .open(path)
            .await
            .with_context(|| "opening existing audit log file"),
        Err(e) => Err(e).with_context(|| "opening audit log file"),
    }
}

#[cfg(windows)]
async fn platform_open(path: &Path) -> Result<File> {
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .await
        .with_context(|| "opening audit log file")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn event_serialises_without_optional_fields() {
        let e = Event::new(NetproxyEventKind::Shutdown);
        let v: serde_json::Value = serde_json::to_value(&e).unwrap();
        assert_eq!(v["event"], "shutdown");
        assert!(v.get("host").is_none());
        assert!(v.get("reason").is_none());
        assert!(v.get("ts").is_some());
    }

    #[test]
    fn event_serialises_full_shape() {
        let e = Event::new(NetproxyEventKind::ConnectAllowed)
            .host("api.example.com")
            .port(443)
            .proto(NetproxyProto::Http)
            .client_id(42);
        let v = serde_json::to_value(&e).unwrap();
        assert_eq!(v["event"], "connect_allowed");
        assert_eq!(v["host"], "api.example.com");
        assert_eq!(v["port"], 443);
        assert_eq!(v["proto"], "http");
        assert_eq!(v["client_id"], 42);
    }

    #[test]
    fn listening_addresses_and_peer_flatten_into_the_record() {
        let e = Event::new(NetproxyEventKind::Listening).listeners(NetproxyListeners {
            http: String::from("127.0.0.1:1"),
            socks: String::from("127.0.0.1:2"),
            unix: None,
            unix_socks: Some(String::from("/tmp/e/socks.sock")),
        });
        let v = serde_json::to_value(&e).unwrap();
        assert_eq!(v["event"], "listening");
        assert_eq!(v["http"], "127.0.0.1:1");
        assert_eq!(v["socks"], "127.0.0.1:2");
        assert_eq!(v["unixSocks"], "/tmp/e/socks.sock");
        assert!(v.get("unix").is_none());
        let accepted = serde_json::to_value(
            Event::new(NetproxyEventKind::Accept)
                .peer("tcp:127.0.0.1:9")
                .detail(
                    Some(WebDecisionDetail::Category),
                    Some(String::from("adult")),
                ),
        )
        .unwrap();
        assert_eq!(accepted["peer"], "tcp:127.0.0.1:9");
        assert_eq!(accepted["detail"], "category");
        assert_eq!(accepted["category_id"], "adult");
        assert!(accepted.get("http").is_none());
    }

    #[tokio::test]
    async fn audit_log_writes_jsonl() {
        let tmp = std::env::temp_dir().join(format!(
            "ellmgate-netproxy-audit-test-{}-{}.jsonl",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0),
        ));
        let _ = std::fs::remove_file(&tmp);
        let log = AuditLog::open(&tmp).await.unwrap();
        log.emit(Event::new(NetproxyEventKind::Accept).client_id(1))
            .await;
        log.emit(
            Event::new(NetproxyEventKind::ConnectDenied)
                .host("evil.example")
                .port(443)
                .proto(NetproxyProto::Http)
                .client_id(1)
                .reason("not_in_allowlist"),
        )
        .await;

        let contents = tokio::fs::read_to_string(&tmp).await.unwrap();
        let lines: Vec<&str> = contents.lines().collect();
        assert_eq!(lines.len(), 2);
        let v0: serde_json::Value = serde_json::from_str(lines[0]).unwrap();
        assert_eq!(v0["event"], "accept");
        let v1: serde_json::Value = serde_json::from_str(lines[1]).unwrap();
        assert_eq!(v1["event"], "connect_denied");
        assert_eq!(v1["reason"], "not_in_allowlist");

        assert!(
            !log.is_poisoned(),
            "log should not be poisoned after successful writes"
        );
        let _ = std::fs::remove_file(&tmp);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn open_refuses_symlink() {
        let dir = std::env::temp_dir();
        let target = dir.join(format!(
            "ellmgate-netproxy-audit-target-{}-{}.jsonl",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0),
        ));
        let link = dir.join(format!(
            "ellmgate-netproxy-audit-link-{}-{}.jsonl",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0),
        ));
        let _ = std::fs::remove_file(&target);
        let _ = std::fs::remove_file(&link);
        std::fs::write(&target, b"").unwrap();
        std::os::unix::fs::symlink(&target, &link).unwrap();

        let res = AuditLog::open(&link).await;
        assert!(res.is_err(), "O_NOFOLLOW must refuse to follow the symlink");
        let meta = std::fs::metadata(&target).unwrap();
        assert_eq!(meta.len(), 0);

        let _ = std::fs::remove_file(&link);
        let _ = std::fs::remove_file(&target);
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn write_failure_poisons_log() {
        let raw = std::fs::OpenOptions::new()
            .append(true)
            .open("/dev/full")
            .expect("/dev/full open");
        let f = tokio::fs::File::from_std(raw);
        let log = AuditLog {
            inner: Arc::new(Mutex::new(f)),
            poisoned: Arc::new(AtomicBool::new(false)),
        };
        assert!(!log.is_poisoned());
        log.emit(Event::new(NetproxyEventKind::Accept).client_id(1))
            .await;
        assert!(
            log.is_poisoned(),
            "poisoned flag should latch after a write failure to /dev/full"
        );
    }
}
