use std::collections::VecDeque;
use std::sync::Arc;

use futures::stream::{self, BoxStream, StreamExt};

use crate::providers::{ChatEvent, ProviderError};

use super::clean::{CleanupRules, ProseCleaner};

pub type ProviderEventStream = BoxStream<'static, Result<ChatEvent, ProviderError>>;

struct CleaningState {
    inner: ProviderEventStream,
    cleaner: ProseCleaner,
    queue: VecDeque<Result<ChatEvent, ProviderError>>,
    finished: bool,
}

impl CleaningState {
    fn finish_into_queue(&mut self, terminal: Option<Result<ChatEvent, ProviderError>>) {
        let tail = self.cleaner.finish();
        if !tail.is_empty() {
            self.queue.push_back(Ok(ChatEvent::Delta(tail)));
        }
        if let Some(event) = terminal {
            self.queue.push_back(event);
        }
        self.finished = true;
    }
}

pub fn clean_assistant_text(
    upstream: ProviderEventStream,
    rules: Option<Arc<CleanupRules>>,
) -> ProviderEventStream {
    let Some(rules) = rules else {
        return upstream;
    };
    let state = CleaningState {
        inner: upstream,
        cleaner: ProseCleaner::new(rules),
        queue: VecDeque::new(),
        finished: false,
    };
    stream::unfold(state, |mut state| async move {
        loop {
            if let Some(event) = state.queue.pop_front() {
                return Some((event, state));
            }
            if state.finished {
                return None;
            }
            match state.inner.next().await {
                Some(Ok(ChatEvent::Delta(chunk))) => {
                    let cleaned = state.cleaner.push(&chunk);
                    if !cleaned.is_empty() {
                        return Some((Ok(ChatEvent::Delta(cleaned)), state));
                    }
                }
                Some(Ok(done @ ChatEvent::Done { .. })) => state.finish_into_queue(Some(Ok(done))),
                Some(other) => return Some((other, state)),
                None => state.finish_into_queue(None),
            }
        }
    })
    .boxed()
}
