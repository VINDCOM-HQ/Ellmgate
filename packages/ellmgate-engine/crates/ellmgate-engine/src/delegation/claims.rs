use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};

use tokio::sync::Notify;

use crate::abort::StopWatch;

const RECHECK: std::time::Duration = std::time::Duration::from_secs(2);

struct Claim {
    ticket: u64,
    session_id: String,
    lineage: Vec<String>,
    globs: Option<Vec<String>>,
    granted: bool,
}

struct Claims {
    by_root: HashMap<String, Vec<Claim>>,
    freed: Arc<Notify>,
}

static CLAIMS: OnceLock<Mutex<Claims>> = OnceLock::new();
static NEXT_TICKET: AtomicU64 = AtomicU64::new(1);

fn claims() -> MutexGuard<'static, Claims> {
    CLAIMS
        .get_or_init(|| {
            Mutex::new(Claims {
                by_root: HashMap::new(),
                freed: Arc::new(Notify::new()),
            })
        })
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

pub(crate) struct WriteClaim<'a> {
    pub root: &'a str,
    pub session_id: &'a str,
    pub parent_session_id: &'a str,
    pub globs: Option<&'a [String]>,
}

pub(crate) struct ClaimGuard {
    root: String,
    ticket: u64,
}

impl Drop for ClaimGuard {
    fn drop(&mut self) {
        release(&self.root, self.ticket);
    }
}

fn release(root: &str, ticket: u64) {
    let mut all = claims();
    if let Some(held) = all.by_root.get_mut(root) {
        held.retain(|claim| claim.ticket != ticket);
        if held.is_empty() {
            all.by_root.remove(root);
        }
    }
    all.freed.notify_waiters();
}

fn related(left: &Claim, right: &Claim) -> bool {
    left.lineage.contains(&right.session_id) || right.lineage.contains(&left.session_id)
}

fn globs_meet(left: &[String], right: &[String]) -> bool {
    left.iter().any(|one| {
        right
            .iter()
            .any(|other| crate::permission::globs_overlap(one, other))
    })
}

fn conflicts(left: &Claim, right: &Claim) -> bool {
    if related(left, right) {
        return false;
    }
    match (&left.globs, &right.globs) {
        (Some(one), Some(other)) => globs_meet(one, other),
        _ => true,
    }
}

fn under_granted(held: &[Claim], claim: &Claim) -> bool {
    held.iter().any(|other| {
        other.granted && other.ticket != claim.ticket && claim.lineage.contains(&other.session_id)
    })
}

fn blocks(held: &[Claim], mine: &Claim, nested: bool, other: &Claim) -> bool {
    if other.ticket == mine.ticket || !conflicts(mine, other) {
        return false;
    }
    other.granted || (!nested && other.ticket < mine.ticket && !under_granted(held, other))
}

fn grantable(held: &[Claim], ticket: u64) -> bool {
    let Some(mine) = held.iter().find(|claim| claim.ticket == ticket) else {
        return false;
    };
    let nested = under_granted(held, mine);
    !held.iter().any(|other| blocks(held, mine, nested, other))
}

struct Inherited {
    lineage: Vec<String>,
    globs: Option<Vec<String>>,
}

fn inherited(held: &[Claim], request: &WriteClaim<'_>) -> Inherited {
    let parent = held
        .iter()
        .find(|claim| claim.session_id == request.parent_session_id);
    let ancestors = parent
        .map(|claim| claim.lineage.clone())
        .unwrap_or_else(|| vec![request.parent_session_id.to_string()]);
    let globs = request
        .globs
        .map(<[String]>::to_vec)
        .or_else(|| parent.and_then(|claim| claim.globs.clone()));
    Inherited {
        lineage: std::iter::once(request.session_id.to_string())
            .chain(ancestors)
            .collect(),
        globs,
    }
}

fn enqueue(request: &WriteClaim<'_>) -> u64 {
    let ticket = NEXT_TICKET.fetch_add(1, Ordering::SeqCst);
    let mut all = claims();
    let held = all.by_root.entry(request.root.to_string()).or_default();
    let Inherited { lineage, globs } = inherited(held, request);
    held.push(Claim {
        ticket,
        session_id: request.session_id.to_string(),
        lineage,
        globs,
        granted: false,
    });
    ticket
}

fn try_grant(root: &str, ticket: u64) -> Result<(), Arc<Notify>> {
    let mut all = claims();
    let freed = all.freed.clone();
    let Some(held) = all.by_root.get_mut(root) else {
        return Err(freed);
    };
    if !grantable(held, ticket) {
        return Err(freed);
    }
    if let Some(claim) = held.iter_mut().find(|claim| claim.ticket == ticket) {
        claim.granted = true;
    }
    Ok(())
}

pub(crate) async fn claim_writes(request: WriteClaim<'_>, stop: &StopWatch) -> Option<ClaimGuard> {
    let ticket = enqueue(&request);
    let guard = ClaimGuard {
        root: request.root.to_string(),
        ticket,
    };
    loop {
        if stop.is_stopped() {
            return None;
        }
        let freed = match try_grant(request.root, ticket) {
            Ok(()) => return Some(guard),
            Err(freed) => freed,
        };
        let notified = freed.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if try_grant(request.root, ticket).is_ok() {
            return Some(guard);
        }
        tokio::select! {
            () = stop.stopped() => return None,
            () = notified => {}
            () = tokio::time::sleep(RECHECK) => {}
        }
    }
}

#[cfg(test)]
pub(crate) fn held(root: &str) -> usize {
    claims()
        .by_root
        .get(root)
        .map_or(0, |held| held.iter().filter(|claim| claim.granted).count())
}

#[cfg(test)]
pub(crate) fn waiting(root: &str) -> usize {
    claims()
        .by_root
        .get(root)
        .map_or(0, |held| held.iter().filter(|claim| !claim.granted).count())
}

#[cfg(test)]
#[path = "claims_tests.rs"]
mod tests;
