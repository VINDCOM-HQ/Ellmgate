use std::fmt;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, Weak};
use std::time::{Duration, SystemTime};

use tracing_subscriber::reload;
use tracing_subscriber::{EnvFilter, Registry};

pub use crate::utc::parse_utc_timestamp;

const REVERT_POLL: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum ManagedLevel {
    Error,
    Warn,
    Info,
    Debug,
}

impl ManagedLevel {
    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "error" => Some(Self::Error),
            "warn" => Some(Self::Warn),
            "info" => Some(Self::Info),
            "debug" => Some(Self::Debug),
            _ => None,
        }
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Error => "error",
            Self::Warn => "warn",
            Self::Info => "info",
            Self::Debug => "debug",
        }
    }

    #[must_use]
    pub const fn directive(self) -> &'static str {
        match self {
            Self::Debug => "info,ellmgate=debug",
            other => other.as_str(),
        }
    }
}

impl fmt::Display for ManagedLevel {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ManagedLogging {
    pub level: ManagedLevel,
    pub debug_until: Option<SystemTime>,
}

impl ManagedLogging {
    #[must_use]
    pub const fn new(level: ManagedLevel) -> Self {
        Self {
            level,
            debug_until: None,
        }
    }

    #[must_use]
    pub fn parse(level: &str, debug_until: Option<&str>) -> Option<Self> {
        let level = ManagedLevel::parse(level)?;
        let debug_until = match debug_until {
            Some(text) => Some(parse_utc_timestamp(text)?),
            None => None,
        };
        Some(Self { level, debug_until })
    }

    #[must_use]
    pub fn effective_at(&self, now: SystemTime) -> ManagedLevel {
        match (self.level, self.debug_until) {
            (ManagedLevel::Debug, Some(until)) if now >= until => ManagedLevel::Info,
            (level, _) => level,
        }
    }

    fn revert_deadline(&self, now: SystemTime) -> Option<SystemTime> {
        match (self.level, self.debug_until) {
            (ManagedLevel::Debug, Some(until)) if now < until => Some(until),
            _ => None,
        }
    }
}

type Reload = Box<dyn Fn(&str) -> bool + Send + Sync>;

#[derive(Default)]
struct State {
    generation: u64,
    applied: Option<ManagedLevel>,
    deadline: Option<SystemTime>,
    timer_started: bool,
}

struct Shared {
    reload: Reload,
    bootstrap: String,
    honours_managed: bool,
    state: Mutex<State>,
    wake: Condvar,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn install(&self, directive: &str) -> bool {
        (self.reload)(directive)
    }
}

#[derive(Clone)]
pub struct LevelHandle {
    shared: Option<Arc<Shared>>,
}

impl fmt::Debug for LevelHandle {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("LevelHandle")
            .field("managed", &self.honours_managed())
            .field("applied", &self.applied())
            .finish()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Applied {
    Ignored,
    Bootstrap,
    Level(ManagedLevel),
}

impl LevelHandle {
    #[must_use]
    pub const fn inert() -> Self {
        Self { shared: None }
    }

    #[must_use]
    pub fn from_reload(
        reload: impl Fn(&str) -> bool + Send + Sync + 'static,
        bootstrap: impl Into<String>,
        honours_managed: bool,
    ) -> Self {
        Self {
            shared: Some(Arc::new(Shared {
                reload: Box::new(reload),
                bootstrap: bootstrap.into(),
                honours_managed,
                state: Mutex::new(State::default()),
                wake: Condvar::new(),
            })),
        }
    }

    #[must_use]
    pub fn honours_managed(&self) -> bool {
        self.shared
            .as_ref()
            .is_some_and(|shared| shared.honours_managed)
    }

    #[must_use]
    pub fn applied(&self) -> Option<ManagedLevel> {
        self.shared
            .as_ref()
            .and_then(|shared| shared.lock().applied)
    }

    #[must_use]
    pub fn in_effect(&self) -> Option<String> {
        let shared = self.shared.as_ref()?;
        let applied = shared.lock().applied;
        Some(applied.map_or_else(
            || shared.bootstrap.clone(),
            |level| level.as_str().to_string(),
        ))
    }

    #[must_use]
    pub fn bootstrap_directive(&self) -> Option<String> {
        self.shared.as_ref().map(|shared| shared.bootstrap.clone())
    }

    pub fn apply(&self, managed: Option<ManagedLogging>) -> Applied {
        self.apply_at(managed, SystemTime::now())
    }

    pub fn apply_at(&self, managed: Option<ManagedLogging>, now: SystemTime) -> Applied {
        let Some(shared) = self.shared.as_ref().filter(|shared| shared.honours_managed) else {
            return Applied::Ignored;
        };
        let mut state = shared.lock();
        state.generation = state.generation.wrapping_add(1);
        let (applied, outcome) = match managed {
            Some(managed) => {
                let level = managed.effective_at(now);
                shared.install(level.directive());
                state.deadline = managed.revert_deadline(now);
                (Some(level), Applied::Level(level))
            }
            None => {
                shared.install(&shared.bootstrap);
                state.deadline = None;
                (None, Applied::Bootstrap)
            }
        };
        let changed = state.applied != applied;
        state.applied = applied;
        let start_timer = state.deadline.is_some() && !state.timer_started;
        if start_timer {
            state.timer_started = true;
        }
        drop(state);
        shared.wake.notify_all();
        if start_timer {
            spawn_reverter(Arc::downgrade(shared));
        }
        if changed {
            tracing::info!(
                level = applied.map_or("default", ManagedLevel::as_str),
                "log level applied"
            );
        }
        outcome
    }
}

fn revert_if_due(shared: &Shared) -> Option<Duration> {
    let mut state = shared.lock();
    let deadline = state.deadline?;
    let now = SystemTime::now();
    match deadline.duration_since(now) {
        Ok(remaining) if !remaining.is_zero() => Some(remaining.min(REVERT_POLL)),
        _ => {
            state.deadline = None;
            state.generation = state.generation.wrapping_add(1);
            shared.install(ManagedLevel::Info.directive());
            state.applied = Some(ManagedLevel::Info);
            drop(state);
            tracing::info!(
                level = ManagedLevel::Info.as_str(),
                "the debug log window ended; log level reverted"
            );
            None
        }
    }
}

fn spawn_reverter(shared: Weak<Shared>) {
    let spawned = std::thread::Builder::new()
        .name("ellmgate-log-level".into())
        .spawn(move || loop {
            let Some(strong) = shared.upgrade() else {
                return;
            };
            let wait = revert_if_due(&strong).unwrap_or(REVERT_POLL);
            let state = strong.lock();
            let _ = strong.wake.wait_timeout(state, wait);
        });
    if spawned.is_err() {
        tracing::warn!("the log level revert timer could not start");
    }
}

pub fn reloadable_filter(
    bootstrap: &str,
    honours_managed: bool,
) -> (reload::Layer<EnvFilter, Registry>, LevelHandle) {
    let initial = EnvFilter::try_new(bootstrap).unwrap_or_else(|_| EnvFilter::new("info"));
    let (layer, handle) = reload::Layer::new(initial);
    let level = LevelHandle::from_reload(
        move |directive| {
            EnvFilter::try_new(directive)
                .ok()
                .is_some_and(|filter| handle.reload(filter).is_ok())
        },
        bootstrap,
        honours_managed,
    );
    (layer, level)
}

#[cfg(test)]
#[path = "level_tests.rs"]
mod tests;
