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
    failed: AppEvent,
    error: &anyhow::Error,
) {
    for follow_up in refusal_follow_ups(error) {
        let _ = tx.send(follow_up).await;
    }
    let _ = tx.send(failed).await;
}

pub async fn report_approval_refusal(
    tx: &tokio::sync::mpsc::Sender<AppEvent>,
    session_id: String,
    approval_id: String,
    error: &anyhow::Error,
) {
    for follow_up in refusal_follow_ups(error) {
        let _ = tx.send(follow_up).await;
    }
    let refused_always = error
        .downcast_ref::<EngineError>()
        .is_some_and(|refusal| refusal.code == ALLOW_ALWAYS_NOT_PERMITTED);
    if refused_always {
        tracing::debug!(session_id = %session_id, "approval for the session refused by policy");
        let _ = tx
            .send(AppEvent::ApprovalAlwaysNotPermitted(approval_id))
            .await;
    }
}

pub fn refusal_follow_ups(error: &anyhow::Error) -> Vec<AppEvent> {
    if let Some(expired) = error.downcast_ref::<ellmgate_client::SessionExpired>() {
        return vec![AppEvent::RuntimeSessionExpired(expired.reason)];
    }
    error
        .downcast_ref::<TurnRefused>()
        .map(|refused| vec![AppEvent::ModelRefused(refused.0.clone())])
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use ellmgate_client::{ExpiryReason, SessionExpired, TurnRefusal};

    use super::*;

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

    #[test]
    fn settings_and_provisioning_changes_reload_the_catalogue() {
        assert!(invalidates_catalog(&event("settings.changed")));
        assert!(invalidates_catalog(&event("provisioning.changed")));
        assert!(!invalidates_catalog(&event("stream.resync_required")));
    }

    #[tokio::test]
    async fn a_session_approval_refused_by_policy_requeues_the_question() {
        let (tx, mut rx) = tokio::sync::mpsc::channel(4);
        let error = anyhow::Error::new(EngineError {
            status: 409,
            code: String::from("allow_always_not_permitted"),
            message: String::new(),
            details: None,
            retry_after_seconds: None,
        });
        report_approval_refusal(&tx, String::from("sn_1"), String::from("ap_1"), &error).await;
        assert!(matches!(
            rx.recv().await,
            Some(AppEvent::ApprovalAlwaysNotPermitted(id)) if id == "ap_1"
        ));
    }

    #[test]
    fn a_model_refusal_opens_the_availability_screen() {
        let refusal = TurnRefusal::ModelNotAvailable {
            suggestions: Vec::new(),
        };
        let follow_ups = refusal_follow_ups(&anyhow::Error::new(TurnRefused(refusal.clone())));
        assert_eq!(follow_ups.len(), 1);
        assert!(matches!(&follow_ups[0], AppEvent::ModelRefused(seen) if *seen == refusal));
    }

    #[test]
    fn a_pending_refusal_opens_the_availability_screen() {
        let follow_ups =
            refusal_follow_ups(&anyhow::Error::new(TurnRefused(TurnRefusal::ConfigPending)));
        assert!(matches!(
            follow_ups.as_slice(),
            [AppEvent::ModelRefused(TurnRefusal::ConfigPending)]
        ));
    }

    #[test]
    fn an_expired_engine_session_carries_its_reason() {
        let error = anyhow::Error::new(SessionExpired {
            reason: ExpiryReason::Absolute,
        });
        assert!(matches!(
            refusal_follow_ups(&error).as_slice(),
            [AppEvent::RuntimeSessionExpired(ExpiryReason::Absolute)]
        ));
    }

    #[test]
    fn other_failures_add_nothing() {
        assert!(refusal_follow_ups(&anyhow::anyhow!("connection refused")).is_empty());
    }

    #[tokio::test]
    async fn the_explanation_arrives_before_the_returned_draft() {
        let (tx, mut rx) = tokio::sync::mpsc::channel(4);
        let error = anyhow::Error::new(TurnRefused(TurnRefusal::ConfigPending));
        let failed = AppEvent::PromptSendFailed(String::from("sn_1"), String::from("draft"));
        report_failure(&tx, failed, &error).await;
        assert!(matches!(rx.recv().await, Some(AppEvent::ModelRefused(_))));
        assert!(matches!(
            rx.recv().await,
            Some(AppEvent::PromptSendFailed(_, _))
        ));
    }
}
