use std::future::Future;

use tokio::sync::{Mutex, MutexGuard, watch};

use super::SignInFailure;

pub(crate) struct Attempts {
    generation: watch::Sender<u64>,
    commit: Mutex<()>,
}

impl Default for Attempts {
    fn default() -> Self {
        Self {
            generation: watch::channel(0).0,
            commit: Mutex::new(()),
        }
    }
}

pub(crate) struct Attempt {
    watcher: watch::Receiver<u64>,
    generation: u64,
}

impl Attempts {
    fn advance(&self) -> u64 {
        let mut reached = 0;
        self.generation.send_modify(|current| {
            *current = current.wrapping_add(1);
            reached = *current;
        });
        reached
    }

    pub(crate) fn begin(&self) -> Attempt {
        let generation = self.advance();
        Attempt {
            watcher: self.generation.subscribe(),
            generation,
        }
    }

    pub(crate) async fn cancel(&self) -> MutexGuard<'_, ()> {
        self.advance();
        self.commit.lock().await
    }

    pub(crate) async fn commit<T, Work, Done>(
        &self,
        attempt: &Attempt,
        work: Work,
    ) -> Result<T, SignInFailure>
    where
        Work: FnOnce() -> Done,
        Done: Future<Output = Result<T, SignInFailure>>,
    {
        let _held = self.commit.lock().await;
        if !attempt.is_current() {
            return Err(SignInFailure::Cancelled);
        }
        work().await
    }
}

impl Attempt {
    pub(crate) fn is_current(&self) -> bool {
        *self.watcher.borrow() == self.generation
    }

    async fn superseded(&self) {
        let started = self.generation;
        let mut watcher = self.watcher.clone();
        let _ = watcher.wait_for(|current| *current != started).await;
    }

    pub(crate) async fn run<T>(
        &self,
        work: impl Future<Output = Result<T, SignInFailure>>,
    ) -> Result<T, SignInFailure> {
        tokio::select! {
            biased;
            () = self.superseded() => Err(SignInFailure::Cancelled),
            outcome = work => outcome,
        }
    }
}

#[cfg(test)]
#[path = "attempt_tests.rs"]
mod tests;
