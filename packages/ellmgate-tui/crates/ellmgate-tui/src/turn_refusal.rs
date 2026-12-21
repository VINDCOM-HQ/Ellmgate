use ellmgate_client::api::EngineEvent;
use ellmgate_client::{EngineError, TurnRefused};

use crate::state::AppEvent;

const ALLOW_ALWAYS_NOT_PERMITTED: &str = "allow_always_not_permitted";

pub fn invalidates_catalog(event: &EngineEvent) -> bool {
    matches!(
        event,
        EngineEvent::ProvisioningChanged(_) | EngineEvent::SettingsChanged(_)
    )
}

pub async fn report_failure(
    tx: &tokio::sync::mpsc::Sender<AppEvent>,
    session_id: &str,
    failed: AppEvent,
    error: &anyhow::Error,
) {
    for follow_up in refusal_follow_ups(session_id, error) {
        let _ = tx.send(follow_up).await;
    }
    let _ = tx.send(failed).await;
}

pub async fn report_compaction_failure(
    tx: &tokio::sync::mpsc::Sender<AppEvent>,
    session_id: &str,
    error: &anyhow::Error,
) {
    let follow_ups = refusal_follow_ups(session_id, error);
    if follow_ups.is_empty() {
        let message = match error.downcast_ref::<EngineError>() {
            Some(refusal) if refusal.status == 409 && refusal.code == "session_busy" => {
                "The session is busy. Try /compact after the current turn finishes."
            }
            Some(_) => "The compaction request failed.",
            None => "Could not confirm the compaction request. Check the session before retrying.",
        };
        let _ = tx.send(AppEvent::Toast(message.to_string())).await;
    } else {
        for event in follow_ups {
            let _ = tx.send(event).await;
        }
    }
}

pub async fn report_approval_refusal(
    tx: &tokio::sync::mpsc::Sender<AppEvent>,
    session_id: String,
    approval_id: String,
    error: &anyhow::Error,
) {
    for follow_up in refusal_follow_ups(&session_id, error) {
        let _ = tx.send(follow_up).await;
    }
    let refused_for_session = error
        .downcast_ref::<EngineError>()
        .is_some_and(|refusal| refusal.code == ALLOW_ALWAYS_NOT_PERMITTED);
    if refused_for_session {
        tracing::debug!(session_id = %session_id, "approval for the session refused by policy");
        let _ = tx.send(AppEvent::SessionApprovalRefused(approval_id)).await;
    }
}

pub fn refusal_follow_ups(session_id: &str, error: &anyhow::Error) -> Vec<AppEvent> {
    if let Some(expired) = error.downcast_ref::<ellmgate_client::SessionExpired>() {
        return vec![AppEvent::RuntimeSessionExpired(expired.reason)];
    }
    if ellmgate_client::is_engine_update_required(error) {
        return vec![AppEvent::EngineUpdateRequired];
    }
    if ellmgate_client::is_policy_hold(error) {
        return vec![AppEvent::PolicyHoldRefused(session_id.to_string())];
    }
    error
        .downcast_ref::<TurnRefused>()
        .map(|refused| vec![AppEvent::ModelRefused(refused.0.clone())])
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use ellmgate_client::api::handshake::HandshakeRefusal;
    use ellmgate_client::{EngineIncompatible, ExpiryReason, SessionExpired, TurnRefusal};

    use super::*;

    #[tokio::test]
    async fn compaction_reports_busy_or_unrecognised_errors_without_echoing_the_response() {
        let (tx, mut rx) = tokio::sync::mpsc::channel(2);
        report_compaction_failure(&tx, "s", &refused(409, "session_busy")).await;
        assert!(
            matches!(rx.recv().await, Some(AppEvent::Toast(message)) if message.contains("session is busy"))
        );
        let private_response = anyhow::Error::new(EngineError {
            status: 500,
            code: "internal".into(),
            message: "synthetic private response".into(),
            details: None,
            retry_after_seconds: None,
        });
        report_compaction_failure(&tx, "s", &private_response).await;
        assert!(
            matches!(rx.recv().await, Some(AppEvent::Toast(message)) if message == "The compaction request failed.")
        );
        report_compaction_failure(
            &tx,
            "s",
            &anyhow::anyhow!("synthetic private transport details"),
        )
        .await;
        assert!(
            matches!(rx.recv().await, Some(AppEvent::Toast(message)) if message.starts_with("Could not confirm") && !message.contains("private"))
        );
    }

    #[tokio::test]
    async fn compaction_preserves_the_existing_typed_model_refusal() {
        let (tx, mut rx) = tokio::sync::mpsc::channel(2);
        let refusal = anyhow::Error::new(TurnRefused(TurnRefusal::ConfigPending));
        report_compaction_failure(&tx, "s", &refusal).await;
        assert!(matches!(
            rx.recv().await,
            Some(AppEvent::ModelRefused(TurnRefusal::ConfigPending))
        ));
        assert!(rx.try_recv().is_err());
    }

    fn event(name: &str) -> EngineEvent {
        ellmgate_client::api::EventFrame {
            event: name.to_string(),
            workspace: None,
            data: serde_json::json!({}),
        }
        .decode()
        .ok()
        .flatten()
        .unwrap_or_else(|| panic!("{name} is a known event"))
    }

    fn refused(status: u16, code: &str) -> anyhow::Error {
        anyhow::Error::new(EngineError {
            status,
            code: String::from(code),
            message: String::new(),
            details: None,
            retry_after_seconds: None,
        })
    }

    #[test]
    fn settings_and_provisioning_changes_reload_the_catalogue() {
        assert!(invalidates_catalog(&event("settings.changed")));
        assert!(invalidates_catalog(&event("provisioning.changed")));
        assert!(!invalidates_catalog(&event("stream.resync_required")));
    }

    #[tokio::test]
    async fn a_session_approval_refused_by_policy_shows_the_question_again() {
        let (tx, mut rx) = tokio::sync::mpsc::channel(4);
        let error = refused(409, "allow_always_not_permitted");
        report_approval_refusal(&tx, String::from("sn_1"), String::from("ap_1"), &error).await;
        assert!(matches!(
            rx.recv().await,
            Some(AppEvent::SessionApprovalRefused(id)) if id == "ap_1"
        ));
    }

    #[tokio::test]
    async fn another_approval_failure_does_not_show_the_question_again() {
        let (tx, mut rx) = tokio::sync::mpsc::channel(4);
        let error = refused(409, "approval_not_pending");
        report_approval_refusal(&tx, String::from("sn_1"), String::from("ap_1"), &error).await;
        drop(tx);
        assert!(rx.recv().await.is_none());
    }

    #[test]
    fn a_model_refusal_opens_the_availability_screen() {
        let refusal = TurnRefusal::ModelNotAvailable {
            suggestions: Vec::new(),
        };
        let follow_ups =
            refusal_follow_ups("sn_1", &anyhow::Error::new(TurnRefused(refusal.clone())));
        assert_eq!(follow_ups.len(), 1);
        assert!(matches!(&follow_ups[0], AppEvent::ModelRefused(seen) if *seen == refusal));
    }

    #[test]
    fn a_pending_refusal_opens_the_availability_screen() {
        let follow_ups = refusal_follow_ups(
            "sn_1",
            &anyhow::Error::new(TurnRefused(TurnRefusal::ConfigPending)),
        );
        assert!(matches!(
            follow_ups.as_slice(),
            [AppEvent::ModelRefused(TurnRefusal::ConfigPending)]
        ));
    }

    #[test]
    fn a_policy_hold_refusal_names_the_session() {
        assert!(matches!(
            refusal_follow_ups("sn_1", &refused(409, "policy_hold")).as_slice(),
            [AppEvent::PolicyHoldRefused(session)] if session == "sn_1"
        ));
    }

    #[test]
    fn a_policy_that_needs_a_newer_engine_asks_for_an_update() {
        let error = anyhow::Error::new(EngineIncompatible(HandshakeRefusal::EngineUpdateRequired));
        assert!(matches!(
            refusal_follow_ups("sn_1", &error).as_slice(),
            [AppEvent::EngineUpdateRequired]
        ));
    }

    #[test]
    fn an_expired_engine_session_carries_its_reason() {
        let error = anyhow::Error::new(SessionExpired {
            reason: ExpiryReason::Absolute,
        });
        assert!(matches!(
            refusal_follow_ups("sn_1", &error).as_slice(),
            [AppEvent::RuntimeSessionExpired(ExpiryReason::Absolute)]
        ));
    }

    #[test]
    fn other_failures_add_nothing() {
        assert!(refusal_follow_ups("sn_1", &anyhow::anyhow!("connection refused")).is_empty());
        assert!(refusal_follow_ups("sn_1", &refused(409, "conflict")).is_empty());
    }

    #[tokio::test]
    async fn the_explanation_arrives_before_the_returned_draft() {
        let (tx, mut rx) = tokio::sync::mpsc::channel(4);
        let error = anyhow::Error::new(TurnRefused(TurnRefusal::ConfigPending));
        let failed = AppEvent::PromptSendFailed(String::from("sn_1"), String::from("draft"));
        report_failure(&tx, "sn_1", failed, &error).await;
        assert!(matches!(rx.recv().await, Some(AppEvent::ModelRefused(_))));
        assert!(matches!(
            rx.recv().await,
            Some(AppEvent::PromptSendFailed(_, _))
        ));
    }
}
