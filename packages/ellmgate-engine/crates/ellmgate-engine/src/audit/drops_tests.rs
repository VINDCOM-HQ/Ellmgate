use super::*;
use std::time::Duration;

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
        .with_max_level(tracing::Level::DEBUG)
        .finish();
    tracing::subscriber::with_default(subscriber, run);
    captured
        .0
        .lock()
        .map(|buffer| String::from_utf8_lossy(&buffer).into_owned())
        .unwrap_or_default()
}

fn house_refusal(status: u16, code: &str, message: &str) -> Reply {
    Reply {
        status,
        body:
            serde_json::json!({ "error": { "code": code, "message": message, "status": status } })
                .to_string(),
        retry_after: None,
    }
}

#[test]
fn drops_add_up_by_cause() {
    let quota = Drops {
        client_quota: 2,
        ..Drops::default()
    };
    let merged = quota.merged(Drops::rejected(3)).merged(Drops {
        queue_bound: 1,
        ..Drops::default()
    });
    assert_eq!(
        merged,
        Drops {
            client_quota: 2,
            queue_bound: 1,
            console_rejected: 3
        }
    );
    assert_eq!(merged.total(), 6);
    assert_eq!(Drops::default().total(), 0);
}

#[test]
fn a_client_quota_drop_never_claims_permission_decisions_were_lost() {
    let text = logged(|| {
        Drops {
            client_quota: 1,
            ..Drops::default()
        }
        .log();
    });
    assert!(text.contains("cause=\"client_quota\""), "{text}");
    assert!(text.contains("dropped=1"), "{text}");
    assert!(text.contains("tool-call decisions were kept"), "{text}");
    assert!(
        !text.contains("permission decisions were discarded"),
        "{text}"
    );
    assert!(!text.contains("queue_bound"), "{text}");
    assert!(!text.contains("console_rejected"), "{text}");
}

#[test]
fn each_cause_is_logged_on_its_own_line() {
    let text = logged(|| {
        Drops {
            client_quota: 0,
            queue_bound: 4,
            console_rejected: 2,
        }
        .log();
    });
    assert_eq!(text.lines().count(), 2, "{text}");
    assert!(text.contains("cause=\"queue_bound\""), "{text}");
    assert!(text.contains("dropped=4"), "{text}");
    assert!(text.contains("cause=\"console_rejected\""), "{text}");
    assert!(text.contains("dropped=2"), "{text}");
    assert!(logged(|| Drops::default().log()).is_empty());
}

#[test]
fn a_refused_batch_is_logged_with_its_status_and_code_but_never_the_console_text() {
    let reply = house_refusal(
        403,
        "audit_device_bound_elsewhere",
        "belongs to Ada Lovelace",
    );
    let text = logged(|| log_undelivered(Some(&reply), SendOutcome::Refused, 12));
    assert!(text.contains("outcome=\"refused\""), "{text}");
    assert!(text.contains("status=403"), "{text}");
    assert!(
        text.contains("code=\"audit_device_bound_elsewhere\""),
        "{text}"
    );
    assert!(text.contains("events=12"), "{text}");
    assert!(!text.contains("Ada Lovelace"), "{text}");
}

#[test]
fn an_unanswered_or_unexplained_batch_is_logged_without_a_code() {
    let unanswered = logged(|| log_undelivered(None, SendOutcome::Retry(None), 3));
    assert!(unanswered.contains("outcome=\"retry\""), "{unanswered}");
    assert!(unanswered.contains("status=0"), "{unanswered}");
    assert!(unanswered.contains("code=\"none\""), "{unanswered}");
    let plain = Reply {
        status: 502,
        body: String::from("<html>Bad Gateway</html>"),
        retry_after: Some(Duration::from_secs(5)),
    };
    let text = logged(|| log_undelivered(Some(&plain), SendOutcome::Retry(plain.retry_after), 1));
    assert!(text.contains("status=502"), "{text}");
    assert!(text.contains("code=\"none\""), "{text}");
    assert!(!text.contains("Bad Gateway"), "{text}");
}

#[test]
fn a_delivered_batch_logs_nothing() {
    let accepted = Reply {
        status: 202,
        body: String::from(r#"{"data":{"accepted":1,"duplicate":0}}"#),
        retry_after: None,
    };
    assert!(logged(|| log_undelivered(Some(&accepted), SendOutcome::Delivered, 1)).is_empty());
}

#[test]
fn every_outcome_has_a_stable_name() {
    assert_eq!(outcome_name(SendOutcome::Delivered), "delivered");
    assert_eq!(outcome_name(SendOutcome::Retry(None)), "retry");
    assert_eq!(outcome_name(SendOutcome::TokenExpired), "token_expired");
    assert_eq!(outcome_name(SendOutcome::Refused), "refused");
    assert_eq!(outcome_name(SendOutcome::Split), "split");
    assert_eq!(outcome_name(SendOutcome::Rejected), "rejected");
}

#[test]
fn only_plain_codes_reach_the_log() {
    assert_eq!(
        loggable_code("audit_device_bound_elsewhere"),
        "audit_device_bound_elsewhere"
    );
    assert_eq!(loggable_code("Bearer abc"), "unrecognised");
    assert_eq!(loggable_code(&"a".repeat(65)), "unrecognised");
}
