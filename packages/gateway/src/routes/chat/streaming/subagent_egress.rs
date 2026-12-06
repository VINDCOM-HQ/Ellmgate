use super::*;

#[derive(Clone)]
pub(super) struct ReplyScreenScope {
    pub(super) scanner: Option<Arc<dyn crate::content_dlp::ContentScanner>>,
    pub(super) authed: AuthContext,
    pub(super) scan_context: gateway_core::content_dlp::DlpScanContext,
}

async fn send_subagent_text(
    tx: &mpsc::Sender<std::result::Result<Event, Infallible>>,
    task_id: &str,
    content: String,
) {
    if content.is_empty() {
        return;
    }
    emit_native_sse(
        tx,
        TurnEvent::SubagentDelta(SubagentDelta {
            id: task_id.to_string(),
            content,
        }),
    )
    .await;
}

pub(super) async fn forward_subagent_deltas(
    mut deltas: mpsc::UnboundedReceiver<String>,
    native: Option<mpsc::Sender<std::result::Result<Event, Infallible>>>,
    task_id: String,
    screen: Option<ReplyScreenScope>,
) {
    let Some(tx) = native else {
        while deltas.recv().await.is_some() {}
        return;
    };
    let mut egress = match screen {
        Some(scope) => {
            Some(ReplyEgress::open(scope.scanner, &scope.authed, scope.scan_context, None).await)
        }
        None => None,
    };
    let mut open = true;
    while let Some(chunk) = deltas.recv().await {
        if !open {
            continue;
        }
        let content = match egress.as_mut() {
            Some(egress) => match egress.feed(&chunk) {
                EgressStep::Emit(text) => text,
                EgressStep::Withheld => {
                    open = false;
                    continue;
                }
            },
            None => chunk,
        };
        send_subagent_text(&tx, &task_id, content).await;
    }
    let Some(mut egress) = egress else {
        return;
    };
    if open && let EgressStep::Emit(tail) = egress.finish().await {
        send_subagent_text(&tx, &task_id, tail).await;
    }
    for report in egress.into_reports() {
        report.await;
    }
}

#[cfg(test)]
#[path = "subagent_egress_tests.rs"]
mod tests;
