use serde_json::json;

use super::table_label;
use crate::storage::Storage;

#[derive(Clone, Default)]
struct CapturedLog(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);

impl std::io::Write for CapturedLog {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if let Ok(mut buffer) = self.0.lock() {
            buffer.extend_from_slice(bytes);
        }
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for CapturedLog {
    type Writer = CapturedLog;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

fn logged(run: impl FnOnce()) -> String {
    let captured = CapturedLog::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(captured.clone())
        .with_ansi(false)
        .with_max_level(tracing::Level::TRACE)
        .finish();
    tracing::subscriber::with_default(subscriber, run);
    captured
        .0
        .lock()
        .map(|buffer| String::from_utf8_lossy(&buffer).into_owned())
        .unwrap_or_default()
}

fn temp_storage(name: &str) -> (Storage, std::path::PathBuf) {
    let root = std::env::temp_dir().join(format!(
        "ellmgate-engine-storage-fault-log-{name}-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    (Storage::at(root.clone()), root)
}

fn session(id: &str) -> serde_json::Value {
    json!({ "id": id, "title": "private_marker title", "time": { "created": 1, "updated": 1 } })
}

fn tamper(root: &std::path::Path) {
    let conn = rusqlite::Connection::open(root.join("local").join("ellmgate.db")).unwrap();
    conn.execute(
        "UPDATE session SET body = CAST(substr(body, 1, length(body) - 1) || CASE WHEN substr(body, -1) = X'00' THEN X'01' ELSE X'00' END AS BLOB)",
        [],
    )
    .unwrap();
}

#[test]
fn an_integrity_failure_is_logged_once_with_the_table_and_later_refusals_are_not_errors() {
    let (storage, root) = temp_storage("integrity");
    let repository = storage.repository().unwrap();
    repository
        .create_session(
            "global",
            &session("sn_private_marker"),
            ellmgate_engine_store::SessionOrigin::Local,
        )
        .unwrap();
    tamper(&root);
    let text = logged(|| {
        assert!(repository.session("global", "sn_private_marker").is_err());
        assert!(storage.ensure_access().is_err());
        assert!(repository.sessions("global").is_err());
    });
    assert_eq!(text.matches("outcome=\"faulted\"").count(), 1, "{text}");
    assert!(text.contains("ERROR"), "{text}");
    assert!(text.contains("table=\"session\""), "{text}");
    assert!(!text.contains("private_marker"), "{text}");
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_request_error_does_not_disable_storage_and_logs_no_fault() {
    let (storage, root) = temp_storage("input");
    let repository = storage.repository().unwrap();
    let text = logged(|| {
        assert!(
            repository
                .create_session(
                    "global",
                    &json!({ "title": "no id" }),
                    ellmgate_engine_store::SessionOrigin::Local
                )
                .is_err()
        );
        assert!(
            repository
                .session("global", "sn_missing")
                .unwrap()
                .is_none()
        );
    });
    assert!(!text.contains("faulted"), "{text}");
    storage.ensure_access().unwrap();
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn only_a_plain_table_name_is_reported() {
    assert_eq!(table_label(Some("message")), "message");
    assert_eq!(table_label(Some("session_state")), "session_state");
    assert_eq!(table_label(None), "none");
    assert_eq!(table_label(Some("Ses 1")), "other");
    assert_eq!(table_label(Some("../escape")), "other");
    assert_eq!(table_label(Some(&"x".repeat(65))), "other");
}
