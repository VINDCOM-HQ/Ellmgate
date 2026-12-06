use super::PhaseClock;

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

#[test]
fn each_phase_is_logged_with_its_own_and_the_running_duration() {
    let text = logged(|| {
        let mut clock = PhaseClock::start("prompt", "ses_1");
        std::thread::sleep(std::time::Duration::from_millis(20));
        clock.mark("history");
        clock.mark("snapshot");
    });
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines.len(), 2, "{text}");
    assert!(lines[0].contains("event=\"turn_timing\""), "{text}");
    assert!(lines[0].contains("stage=\"prompt\""), "{text}");
    assert!(lines[0].contains("session_id=\"ses_1\""), "{text}");
    assert!(lines[0].contains("phase=\"history\""), "{text}");
    assert!(lines[1].contains("phase=\"snapshot\""), "{text}");
    let phase_ms = |line: &str| -> u64 {
        line.split("phase_ms=")
            .nth(1)
            .and_then(|rest| rest.split_whitespace().next())
            .and_then(|value| value.parse().ok())
            .unwrap_or(0)
    };
    let total_ms = |line: &str| -> u64 {
        line.split("total_ms=")
            .nth(1)
            .and_then(|rest| rest.split_whitespace().next())
            .and_then(|value| value.parse().ok())
            .unwrap_or(0)
    };
    assert!(phase_ms(lines[0]) >= 20, "{text}");
    assert!(phase_ms(lines[1]) < 20, "{text}");
    assert!(total_ms(lines[1]) >= 20, "{text}");
}

#[test]
fn a_slow_phase_is_raised_to_a_warning() {
    let text = logged(|| {
        let mut clock =
            PhaseClock::start_with_threshold("turn", "ses_1", std::time::Duration::from_millis(5));
        std::thread::sleep(std::time::Duration::from_millis(10));
        clock.mark("mcp_inventory");
        clock.mark("tools");
    });
    let lines: Vec<&str> = text.lines().collect();
    assert!(lines[0].contains("WARN"), "{text}");
    assert!(lines[0].contains("phase=\"mcp_inventory\""), "{text}");
    assert!(lines[1].contains("DEBUG"), "{text}");
}
