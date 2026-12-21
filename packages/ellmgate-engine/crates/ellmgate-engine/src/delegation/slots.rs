use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};

use tokio::sync::Notify;

use crate::abort::StopWatch;
use crate::harness::limits::RunLimits;

const RECHECK: std::time::Duration = std::time::Duration::from_secs(2);

struct Waiter {
    run: u64,
    delegator: String,
    limit: usize,
}

struct Pool {
    admitted: usize,
    running: usize,
    by_delegator: HashMap<String, usize>,
    waiting: VecDeque<Waiter>,
    freed: Arc<Notify>,
}

impl Pool {
    fn new() -> Self {
        Self {
            admitted: 0,
            running: 0,
            by_delegator: HashMap::new(),
            waiting: VecDeque::new(),
            freed: Arc::new(Notify::new()),
        }
    }

    fn running_for(&self, delegator: &str) -> usize {
        self.by_delegator.get(delegator).copied().unwrap_or(0)
    }

    fn line_up(&mut self, run: u64, delegator: &str, limit: usize) {
        match self.waiting.iter_mut().find(|waiter| waiter.run == run) {
            Some(waiter) => waiter.limit = limit,
            None => self.waiting.push_back(Waiter {
                run,
                delegator: delegator.to_string(),
                limit,
            }),
        }
    }

    fn next_to_start(&self) -> Option<u64> {
        self.waiting
            .iter()
            .find(|waiter| self.running_for(&waiter.delegator) < waiter.limit)
            .map(|waiter| waiter.run)
    }

    fn start(&mut self, run: u64, delegator: &str) {
        self.waiting.retain(|waiter| waiter.run != run);
        self.running += 1;
        *self.by_delegator.entry(delegator.to_string()).or_insert(0) += 1;
    }

    fn finish(&mut self, delegator: &str) {
        self.running = self.running.saturating_sub(1);
        let emptied = self.by_delegator.get_mut(delegator).is_some_and(|count| {
            *count = count.saturating_sub(1);
            *count == 0
        });
        if emptied {
            self.by_delegator.remove(delegator);
        }
    }
}

struct Place {
    root: String,
    delegator: String,
    session_id: String,
    limits: RunLimits,
}

type Held = HashMap<u64, Place>;

static POOLS: OnceLock<Mutex<HashMap<String, Pool>>> = OnceLock::new();
static BUSY: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
static HELD: OnceLock<Mutex<Held>> = OnceLock::new();
static NEXT_RUN: AtomicU64 = AtomicU64::new(1);

fn locked<T>(cell: &'static OnceLock<Mutex<T>>, init: fn() -> T) -> MutexGuard<'static, T> {
    cell.get_or_init(|| Mutex::new(init()))
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

fn pools() -> MutexGuard<'static, HashMap<String, Pool>> {
    locked(&POOLS, HashMap::new)
}

fn busy() -> MutexGuard<'static, HashMap<String, u64>> {
    locked(&BUSY, HashMap::new)
}

fn held() -> MutexGuard<'static, Held> {
    locked(&HELD, HashMap::new)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Refusal {
    Busy,
    Full(usize),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Stopped;

pub(crate) struct Admitting<'a> {
    pub root: &'a str,
    pub session_id: Option<&'a str>,
    pub parent_session_id: &'a str,
    pub limits: RunLimits,
}

pub(crate) struct Admission {
    run: u64,
    root: String,
    delegator: String,
    session_id: Option<String>,
    limits: RunLimits,
    stop: StopWatch,
}

fn claim(session_id: &str, run: u64) -> Result<(), Refusal> {
    let mut claims = busy();
    if claims.contains_key(session_id) {
        return Err(Refusal::Busy);
    }
    claims.insert(session_id.to_string(), run);
    Ok(())
}

fn release_claim(session_id: &str, run: u64) {
    let mut claims = busy();
    if claims.get(session_id) == Some(&run) {
        claims.remove(session_id);
    }
}

pub(crate) fn admit(request: Admitting<'_>) -> Result<Admission, Refusal> {
    let run = NEXT_RUN.fetch_add(1, Ordering::SeqCst);
    let queued = super::limits::queued(request.limits);
    let mut all = pools();
    let admitted = all.get(request.root).map_or(0, |pool| pool.admitted);
    if admitted >= queued {
        return Err(Refusal::Full(queued));
    }
    if let Some(session) = request.session_id {
        claim(session, run)?;
    }
    all.entry(request.root.to_string())
        .or_insert_with(Pool::new)
        .admitted += 1;
    drop(all);
    Ok(Admission {
        run,
        root: request.root.to_string(),
        delegator: request.parent_session_id.to_string(),
        session_id: request.session_id.map(str::to_string),
        limits: request.limits,
        stop: StopWatch::on(request.parent_session_id),
    })
}

struct Turn<'a> {
    root: &'a str,
    delegator: &'a str,
    run: u64,
    limits: RunLimits,
}

fn take_turn(turn: &Turn<'_>) -> Result<bool, Arc<Notify>> {
    let tree_limit = super::limits::tree_running_now(turn.limits, turn.root);
    let own_limit = super::limits::delegator_running(turn.limits);
    let mut all = pools();
    let Some(pool) = all.get_mut(turn.root) else {
        return Ok(false);
    };
    pool.line_up(turn.run, turn.delegator, own_limit);
    if pool.running < tree_limit && pool.next_to_start() == Some(turn.run) {
        pool.start(turn.run, turn.delegator);
        pool.freed.notify_waiters();
        return Ok(true);
    }
    Err(pool.freed.clone())
}

fn leave_line(root: &str, run: u64) {
    let mut all = pools();
    if let Some(pool) = all.get_mut(root) {
        pool.waiting.retain(|waiter| waiter.run != run);
        pool.freed.notify_waiters();
    }
}

fn give_back(root: &str, delegator: &str) {
    let mut all = pools();
    if let Some(pool) = all.get_mut(root) {
        pool.finish(delegator);
        pool.freed.notify_waiters();
    }
}

struct InLine<'a> {
    root: &'a str,
    run: u64,
}

impl Drop for InLine<'_> {
    fn drop(&mut self) {
        leave_line(self.root, self.run);
    }
}

async fn wait_for_place(turn: &Turn<'_>, stop: &StopWatch) -> Result<bool, Stopped> {
    let _in_line = InLine {
        root: turn.root,
        run: turn.run,
    };
    loop {
        if stop.is_stopped() {
            return Err(Stopped);
        }
        let freed = match take_turn(turn) {
            Ok(taken) => return Ok(taken),
            Err(freed) => freed,
        };
        let notified = freed.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if let Ok(taken) = take_turn(turn) {
            return Ok(taken);
        }
        tokio::select! {
            () = stop.stopped() => {}
            () = notified => {}
            () = tokio::time::sleep(RECHECK) => {}
        }
    }
}

fn hold(run: u64, place: Place) {
    held().insert(run, place);
}

impl Admission {
    pub(crate) fn bind(&mut self, session_id: &str) -> Result<(), Refusal> {
        if self.session_id.as_deref() == Some(session_id) {
            return Ok(());
        }
        claim(session_id, self.run)?;
        self.session_id = Some(session_id.to_string());
        Ok(())
    }

    pub(crate) fn stop_watch(&self) -> &StopWatch {
        &self.stop
    }

    pub(crate) async fn start(self) -> Result<Slot, Stopped> {
        let turn = Turn {
            root: &self.root,
            delegator: &self.delegator,
            run: self.run,
            limits: self.limits,
        };
        let taken = wait_for_place(&turn, &self.stop).await?;
        if taken {
            hold(
                self.run,
                Place {
                    root: self.root.clone(),
                    delegator: self.delegator.clone(),
                    session_id: self.session_id.clone().unwrap_or_default(),
                    limits: self.limits,
                },
            );
        }
        Ok(Slot { _admission: self })
    }
}

impl Drop for Admission {
    fn drop(&mut self) {
        let place = held().remove(&self.run);
        if let Some(place) = place {
            give_back(&place.root, &place.delegator);
        }
        leave_line(&self.root, self.run);
        if let Some(session) = &self.session_id {
            release_claim(session, self.run);
            super::forget_idle(session);
        }
        let mut all = pools();
        let emptied = all.get_mut(&self.root).is_some_and(|pool| {
            pool.admitted = pool.admitted.saturating_sub(1);
            pool.admitted == 0
        });
        if emptied {
            all.remove(&self.root);
        }
    }
}

pub(crate) struct Slot {
    _admission: Admission,
}

pub(crate) struct Paused {
    root: String,
    delegator: String,
    session_id: String,
    run: Option<u64>,
    limits: RunLimits,
}

pub(crate) fn is_admitted(session_id: &str) -> bool {
    busy().contains_key(session_id)
}

pub(crate) fn pause(_root: &str, session_id: &str) -> Paused {
    let mut places = held();
    let run = places
        .iter()
        .find(|(_, place)| place.session_id == session_id)
        .map(|(run, _)| *run);
    let taken = run.and_then(|run| places.remove(&run).map(|place| (run, place)));
    drop(places);
    if let Some((_, place)) = &taken {
        give_back(&place.root, &place.delegator);
    }
    Paused {
        root: taken
            .as_ref()
            .map(|(_, place)| place.root.clone())
            .unwrap_or_default(),
        delegator: taken
            .as_ref()
            .map(|(_, place)| place.delegator.clone())
            .unwrap_or_default(),
        session_id: session_id.to_string(),
        limits: taken
            .as_ref()
            .map(|(_, place)| place.limits)
            .unwrap_or_default(),
        run: taken.map(|(run, _)| run),
    }
}

async fn take_back(paused: &Paused, run: u64, stop: &StopWatch) {
    let turn = Turn {
        root: &paused.root,
        delegator: &paused.delegator,
        run,
        limits: paused.limits,
    };
    let Ok(taken) = wait_for_place(&turn, stop).await else {
        return;
    };
    if !taken {
        return;
    }
    if busy().get(&paused.session_id) == Some(&run) {
        hold(
            run,
            Place {
                root: paused.root.clone(),
                delegator: paused.delegator.clone(),
                session_id: paused.session_id.clone(),
                limits: paused.limits,
            },
        );
    } else {
        give_back(&paused.root, &paused.delegator);
    }
}

pub(crate) async fn resume(paused: Paused) {
    let Some(run) = paused.run else {
        return;
    };
    let stop = StopWatch::on(&paused.session_id);
    take_back(&paused, run, &stop).await;
}

pub(crate) async fn while_waiting<T>(
    session_id: &str,
    wait: impl std::future::Future<Output = T>,
) -> T {
    let root = super::approval_session(session_id);
    let paused = pause(&root, session_id);
    let outcome = wait.await;
    resume(paused).await;
    outcome
}

#[cfg(test)]
#[path = "slots_support_tests.rs"]
mod support;
#[cfg(test)]
pub(crate) use support::{admit_for_tests, occupy, running, tracked, waiting};

#[cfg(test)]
#[path = "slots_tests.rs"]
mod tests;
