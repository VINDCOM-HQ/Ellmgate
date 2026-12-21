use serde_json::Value;

use super::scope::Writes;
use crate::AppState;
use crate::delegation::claims::{ClaimGuard, WriteClaim, claim_writes};
use crate::delegation::slots::Admission;

pub(crate) struct ChildRun {
    pub admission: Admission,
    pub writes: Option<Writes>,
}

fn run_child_loop<'a>(
    state: &'a AppState,
    directory: &'a str,
    session_id: &'a str,
    place: (&'a str, &'a str),
) -> std::pin::Pin<Box<dyn std::future::Future<Output = anyhow::Result<Value>> + Send + 'a>> {
    Box::pin(crate::prompt::drive_session(
        state, directory, session_id, place.0, place.1,
    ))
}

async fn claimed(
    writes: Option<&Writes>,
    child_session_id: &str,
    admission: &Admission,
) -> anyhow::Result<Option<ClaimGuard>> {
    let Some(writes) = writes else {
        return Ok(None);
    };
    let request = WriteClaim {
        root: &writes.root,
        session_id: child_session_id,
        parent_session_id: &writes.parent_session_id,
        globs: writes.globs.as_deref(),
    };
    claim_writes(request, admission.stop_watch())
        .await
        .map(Some)
        .ok_or_else(crate::delegation::stopped_before_start)
}

pub(super) async fn run_governed_child(
    state: &AppState,
    directory: &str,
    child_session_id: &str,
    place: (&str, &str),
    run: ChildRun,
) -> anyhow::Result<Value> {
    let ChildRun { admission, writes } = run;
    let claim = claimed(writes.as_ref(), child_session_id, &admission).await?;
    let slot = admission
        .start()
        .await
        .map_err(|_| crate::delegation::stopped_before_start())?;
    let result = run_child_loop(state, directory, child_session_id, place).await;
    drop(slot);
    drop(claim);
    crate::run_usage::settle(state, directory, child_session_id).await;
    result
}
