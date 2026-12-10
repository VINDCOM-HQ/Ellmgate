use anyhow::Result;
use ellmgate_engine_api::handshake::HandshakeRefusal;
use ellmgate_engine_api::session::BackgroundProcess;

use super::call::{EngineError, EngineIncompatible, accept};
use super::{Client, segment};

pub const POLICY_HOLD_CODE: &str = "policy_hold";
const CONFLICT: u16 = 409;
const NOT_FOUND: u16 = 404;

fn session_path(session_id: &str, rest: &str) -> String {
    format!("/sessions/{}{rest}", segment(session_id))
}

pub fn is_policy_hold(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<EngineError>()
        .is_some_and(|refusal| refusal.status == CONFLICT && refusal.code == POLICY_HOLD_CODE)
}

pub fn is_engine_update_required(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<EngineIncompatible>()
        .is_some_and(|refusal| refusal.0 == HandshakeRefusal::EngineUpdateRequired)
}

pub fn is_gone(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<EngineError>()
        .is_some_and(|refusal| refusal.status == NOT_FOUND)
}

impl Client {
    pub async fn background_processes(&self, session_id: &str) -> Result<Vec<BackgroundProcess>> {
        self.list(
            &session_path(session_id, "/background-processes"),
            &[],
            "listBackgroundProcesses",
        )
        .await
    }

    pub async fn stop_background_process(&self, session_id: &str, process_id: &str) -> Result<()> {
        let rest = format!("/background-processes/{}", segment(process_id));
        accept(
            self.request(reqwest::Method::DELETE, &session_path(session_id, &rest)),
            "stopBackgroundProcess",
        )
        .await
    }

    pub async fn acknowledge_policy_hold(&self, session_id: &str) -> Result<()> {
        accept(
            self.request(
                reqwest::Method::POST,
                &session_path(session_id, "/policy-hold/acknowledgement"),
            ),
            "acknowledgePolicyHold",
        )
        .await
    }
}
