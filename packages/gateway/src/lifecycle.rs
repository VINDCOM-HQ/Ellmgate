use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

struct Inner {
    tasks: TaskTracker,
    stream_cutoff: CancellationToken,
    draining: AtomicBool,
}

#[derive(Clone)]
pub struct Lifecycle {
    inner: Arc<Inner>,
}

impl Default for Lifecycle {
    fn default() -> Self {
        Self::new()
    }
}

impl Lifecycle {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Inner {
                tasks: TaskTracker::new(),
                stream_cutoff: CancellationToken::new(),
                draining: AtomicBool::new(false),
            }),
        }
    }

    pub fn spawn<F>(&self, task: F)
    where
        F: Future<Output = ()> + Send + 'static,
    {
        drop(self.inner.tasks.spawn(task));
    }

    pub fn begin_draining(&self) {
        self.inner.draining.store(true, Ordering::Release);
    }

    pub fn is_draining(&self) -> bool {
        self.inner.draining.load(Ordering::Acquire)
    }

    pub fn stream_cutoff(&self) -> CancellationToken {
        self.inner.stream_cutoff.clone()
    }

    pub fn cut_off_streams(&self) {
        self.inner.stream_cutoff.cancel();
    }

    pub async fn drain_tasks(&self, limit: Duration) -> usize {
        self.inner.tasks.close();
        if tokio::time::timeout(limit, self.inner.tasks.wait())
            .await
            .is_ok()
        {
            return 0;
        }
        let unfinished = self.inner.tasks.len();
        tracing::warn!(
            unfinished,
            "post-response tasks were still running when the shutdown drain window closed and will be dropped"
        );
        unfinished
    }
}

static GLOBAL: LazyLock<Lifecycle> = LazyLock::new(Lifecycle::new);

pub fn global() -> &'static Lifecycle {
    &GLOBAL
}

pub fn spawn_tracked<F>(task: F)
where
    F: Future<Output = ()> + Send + 'static,
{
    global().spawn(task);
}

#[cfg(test)]
#[path = "lifecycle_tests.rs"]
mod tests;
