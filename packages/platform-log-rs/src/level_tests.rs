use std::io;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use tracing_subscriber::fmt::MakeWriter;
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::Layer;

use super::*;

#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl Captured {
    fn text(&self) -> String {
        self.0
            .lock()
            .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
            .unwrap_or_default()
    }
}

impl io::Write for Captured {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        if let Ok(mut bytes) = self.0.lock() {
            bytes.extend_from_slice(data);
        }
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl<'a> MakeWriter<'a> for Captured {
    type Writer = Self;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

fn subscriber(
    bootstrap: &str,
    honours_managed: bool,
) -> (
    impl tracing::Subscriber + Send + Sync,
    LevelHandle,
    Captured,
) {
    let captured = Captured::default();
    let (filter, handle) = reloadable_filter(bootstrap, honours_managed);
    let layer = tracing_subscriber::fmt::layer()
        .with_ansi(false)
        .with_writer(captured.clone())
        .with_filter(filter);
    (tracing_subscriber::registry().with(layer), handle, captured)
}

#[test]
fn debug_turns_on_ellmgate_targets_only() {
    assert_eq!(ManagedLevel::Debug.directive(), "info,ellmgate=debug");
    for level in [ManagedLevel::Error, ManagedLevel::Warn, ManagedLevel::Info] {
        assert_eq!(level.directive(), level.as_str());
    }
    assert_eq!(ManagedLevel::parse("trace"), None);
    assert_eq!(ManagedLevel::parse("Debug"), None);
}

#[test]
fn a_managed_level_replaces_the_bootstrap_filter_and_clearing_restores_it() {
    let (subscriber, handle, captured) = subscriber("info", true);
    tracing::subscriber::with_default(subscriber, || {
        tracing::info!(target: "ellmgate_engine::x", "first info");
        assert_eq!(
            handle.apply(Some(ManagedLogging::new(ManagedLevel::Warn))),
            Applied::Level(ManagedLevel::Warn)
        );
        tracing::info!(target: "ellmgate_engine::x", "hidden info");
        tracing::warn!(target: "ellmgate_engine::x", "shown warn");
        handle.apply(Some(ManagedLogging::new(ManagedLevel::Debug)));
        tracing::debug!(target: "ellmgate_engine::x", "own debug");
        tracing::debug!(target: "hyper::proto", "library debug");
        assert_eq!(handle.apply(None), Applied::Bootstrap);
        tracing::debug!(target: "ellmgate_engine::x", "debug after clearing");
        tracing::info!(target: "ellmgate_engine::x", "info after clearing");
    });
    let text = captured.text();
    for shown in [
        "first info",
        "shown warn",
        "own debug",
        "info after clearing",
    ] {
        assert!(text.contains(shown), "{shown} missing from {text}");
    }
    for hidden in ["hidden info", "library debug", "debug after clearing"] {
        assert!(!text.contains(hidden), "{hidden} leaked into {text}");
    }
    assert_eq!(handle.applied(), None);
    assert_eq!(handle.in_effect().as_deref(), Some("info"));
    handle.apply(Some(ManagedLogging::new(ManagedLevel::Debug)));
    assert_eq!(handle.in_effect().as_deref(), Some("debug"));
    assert_eq!(LevelHandle::inert().in_effect(), None);
}

#[test]
fn a_handle_that_keeps_the_environment_ignores_the_console() {
    let (subscriber, handle, captured) = subscriber("debug", false);
    tracing::subscriber::with_default(subscriber, || {
        assert_eq!(
            handle.apply(Some(ManagedLogging::new(ManagedLevel::Error))),
            Applied::Ignored
        );
        tracing::debug!(target: "ellmgate_engine::x", "still debug");
    });
    assert!(captured.text().contains("still debug"));
    assert_eq!(handle.applied(), None);
    assert_eq!(LevelHandle::inert().apply(None), Applied::Ignored);
}

#[test]
fn an_ended_debug_window_applies_info() {
    let now = SystemTime::now();
    let ended = ManagedLogging {
        level: ManagedLevel::Debug,
        debug_until: Some(now - Duration::from_secs(1)),
    };
    let (_subscriber, handle, _captured) = subscriber("info", true);
    assert_eq!(
        handle.apply_at(Some(ended), now),
        Applied::Level(ManagedLevel::Info)
    );
    let open = ManagedLogging {
        level: ManagedLevel::Debug,
        debug_until: Some(now + Duration::from_secs(3600)),
    };
    assert_eq!(
        handle.apply_at(Some(open), now),
        Applied::Level(ManagedLevel::Debug)
    );
    let warn_with_end = ManagedLogging {
        level: ManagedLevel::Warn,
        debug_until: Some(now - Duration::from_secs(1)),
    };
    assert_eq!(warn_with_end.effective_at(now), ManagedLevel::Warn);
}

#[test]
fn the_debug_window_reverts_to_info_without_a_new_config() {
    let (subscriber, handle, captured) = subscriber("info", true);
    let dispatch = tracing::Dispatch::new(subscriber);
    tracing::dispatcher::with_default(&dispatch, || {
        handle.apply(Some(ManagedLogging {
            level: ManagedLevel::Debug,
            debug_until: Some(SystemTime::now() + Duration::from_millis(300)),
        }));
        tracing::debug!(target: "ellmgate_engine::x", "inside the window");
    });
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while handle.applied() != Some(ManagedLevel::Info) && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(handle.applied(), Some(ManagedLevel::Info));
    tracing::dispatcher::with_default(&dispatch, || {
        tracing::debug!(target: "ellmgate_engine::x", "after the window");
    });
    let text = captured.text();
    assert!(text.contains("inside the window"), "{text}");
    assert!(!text.contains("after the window"), "{text}");
}

#[test]
fn a_new_config_cancels_a_pending_revert() {
    let (_subscriber, handle, _captured) = subscriber("info", true);
    handle.apply(Some(ManagedLogging {
        level: ManagedLevel::Debug,
        debug_until: Some(SystemTime::now() + Duration::from_millis(200)),
    }));
    handle.apply(Some(ManagedLogging::new(ManagedLevel::Warn)));
    std::thread::sleep(Duration::from_millis(600));
    assert_eq!(handle.applied(), Some(ManagedLevel::Warn));
}

#[test]
fn managed_logging_parses_the_wire_strings() {
    let parsed = ManagedLogging::parse("debug", Some("2030-01-01T00:00:00.000Z"));
    assert!(parsed.is_some_and(|managed| managed.debug_until.is_some()));
    assert_eq!(ManagedLogging::parse("trace", None), None);
    assert_eq!(ManagedLogging::parse("debug", Some("tomorrow")), None);
}
