use std::cell::RefCell;
use std::io;
use std::sync::{Arc, Mutex, OnceLock};

use tracing::Level;
use tracing::subscriber::Interest;
use tracing_subscriber::Layer;
use tracing_subscriber::filter::DynFilterFn;
use tracing_subscriber::layer::SubscriberExt;

type Buffer = Arc<Mutex<Vec<u8>>>;

thread_local! {
    static ACTIVE: RefCell<Option<Buffer>> = const { RefCell::new(None) };
}

static INSTALLED: OnceLock<bool> = OnceLock::new();

fn active_buffer() -> Option<Buffer> {
    ACTIVE.try_with(|slot| slot.borrow().clone()).ok().flatten()
}

struct ThreadWriter;

impl io::Write for ThreadWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if let Some(buffer) = active_buffer()
            && let Ok(mut guard) = buffer.lock()
        {
            guard.extend_from_slice(buf);
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub(crate) fn install() {
    let installed = *INSTALLED.get_or_init(|| {
        let filter = DynFilterFn::new(|metadata, _| {
            *metadata.level() <= Level::INFO && active_buffer().is_some()
        })
        .with_callsite_filter(|metadata| {
            if *metadata.level() <= Level::INFO {
                Interest::sometimes()
            } else {
                Interest::never()
            }
        });
        let layer = tracing_subscriber::fmt::layer()
            .with_writer(|| ThreadWriter)
            .with_ansi(false)
            .with_filter(filter);
        tracing::subscriber::set_global_default(tracing_subscriber::registry().with(layer)).is_ok()
    });
    assert!(
        installed,
        "another global tracing subscriber was installed first"
    );
}

pub(crate) struct LogCapture {
    buffer: Buffer,
    previous: Option<Buffer>,
}

pub(crate) fn capture() -> LogCapture {
    install();
    let buffer: Buffer = Arc::default();
    let previous = ACTIVE.with(|slot| slot.replace(Some(Arc::clone(&buffer))));
    LogCapture { buffer, previous }
}

impl LogCapture {
    pub(crate) fn text(&self) -> String {
        self.buffer
            .lock()
            .map(|buffer| String::from_utf8_lossy(&buffer).to_string())
            .unwrap_or_default()
    }
}

impl Drop for LogCapture {
    fn drop(&mut self) {
        let previous = self.previous.take();
        ACTIVE.with(|slot| slot.replace(previous));
    }
}
