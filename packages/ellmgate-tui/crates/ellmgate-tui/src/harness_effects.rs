use ellmgate_client::{Client, TurnRequest};
use tokio::sync::mpsc;

use crate::state::{AppEvent, HarnessEffect, HarnessEvent};

async fn send(tx: &mpsc::Sender<AppEvent>, event: HarnessEvent) {
    let _ = tx.send(AppEvent::Harness(event)).await;
}

async fn load_sub_agents(client: Client, tx: mpsc::Sender<AppEvent>, session_id: String) {
    match client.list_sub_agents(&session_id).await {
        Ok(runs) => {
            send(
                &tx,
                HarnessEvent::SubAgents {
                    session_id: session_id.clone(),
                    runs,
                },
            )
            .await
        }
        Err(error) => tracing::debug!(session_id = %session_id, "sub-agent list failed: {error}"),
    }
    if let Ok(session) = client.get_session(&session_id).await {
        let _ = tx.send(AppEvent::SessionRefreshed(session)).await;
    }
}

async fn load_trigger_results(client: Client, tx: mpsc::Sender<AppEvent>, session_id: String) {
    match client.list_trigger_results(&session_id).await {
        Ok(results) => {
            send(
                &tx,
                HarnessEvent::TriggerResults {
                    session_id,
                    results,
                },
            )
            .await
        }
        Err(error) => {
            tracing::debug!(session_id = %session_id, "trigger result list failed: {error}")
        }
    }
}

struct Improvement {
    session_id: String,
    text: String,
    model: Option<(String, String)>,
    agent: Option<String>,
    variant: Option<String>,
}

async fn start_improvement(client: Client, tx: mpsc::Sender<AppEvent>, run: Improvement) {
    let request = TurnRequest {
        text: &run.text,
        model: run.model.as_ref().map(|(p, m)| (p.as_str(), m.as_str())),
        agent: run.agent.as_deref(),
        variant: run.variant.as_deref(),
        mentions: &[],
    };
    let Err(error) = client.start_improvement(&run.session_id, &request).await else {
        return;
    };
    let refused = AppEvent::Harness(HarnessEvent::ImprovementRefused {
        session_id: run.session_id.clone(),
        task: run.text.clone(),
        unavailable: ellmgate_client::is_improvement_unavailable(&error),
    });
    crate::turn_refusal::report_failure(&tx, &run.session_id, refused, &error).await;
}

async fn settle_lesson(client: Client, tx: mpsc::Sender<AppEvent>, lesson_id: String, kept: bool) {
    let ok = if kept {
        client.keep_lesson(&lesson_id).await.is_ok()
    } else {
        client.discard_lesson(&lesson_id).await.is_ok()
    };
    send(
        &tx,
        HarnessEvent::LessonSettled {
            lesson_id,
            kept,
            ok,
        },
    )
    .await;
}

pub(crate) fn run(client: &Client, tx: &mpsc::Sender<AppEvent>, effect: HarnessEffect) {
    let client = client.clone();
    let tx = tx.clone();
    match effect {
        HarnessEffect::LoadSubAgents { session_id } => {
            tokio::spawn(load_sub_agents(client, tx, session_id));
        }
        HarnessEffect::LoadTriggerResults { session_id } => {
            tokio::spawn(load_trigger_results(client, tx, session_id));
        }
        HarnessEffect::StartImprovement {
            session_id,
            text,
            model,
            agent,
            variant,
        } => {
            let run = Improvement {
                session_id,
                text,
                model,
                agent,
                variant,
            };
            tokio::spawn(start_improvement(client, tx, run));
        }
        HarnessEffect::KeepLesson { lesson_id } => {
            tokio::spawn(settle_lesson(client, tx, lesson_id, true));
        }
        HarnessEffect::DiscardLesson { lesson_id } => {
            tokio::spawn(settle_lesson(client, tx, lesson_id, false));
        }
        HarnessEffect::DeleteLesson { lesson_id } => {
            tokio::spawn(async move {
                let ok = client.delete_lesson(&lesson_id).await.is_ok();
                send(&tx, HarnessEvent::LessonDeleted { ok }).await;
            });
        }
        HarnessEffect::ClearLessons => {
            tokio::spawn(async move {
                let removed = client.clear_lessons().await.ok();
                send(&tx, HarnessEvent::LessonsCleared { removed }).await;
            });
        }
    }
}
