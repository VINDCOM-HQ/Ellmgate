use anyhow::Result;
use ellmgate_engine_api::improvement::{HarnessLesson, LessonsCleared};
use ellmgate_engine_api::message::TurnAccepted;
use ellmgate_engine_api::sub_agent::SubAgentRun;

use super::call::{EngineError, accept, decode};
use super::listed_trigger::ListedTriggerResult;
use super::turns::TurnRequest;
use super::{Client, segment};

pub const IMPROVEMENT_UNAVAILABLE_CODE: &str = "improvement_unavailable";
const CONFLICT: u16 = 409;

fn session_path(session_id: &str, rest: &str) -> String {
    format!("/sessions/{}{rest}", segment(session_id))
}

fn lesson_path(lesson_id: &str, rest: &str) -> String {
    format!("/lessons/{}{rest}", segment(lesson_id))
}

pub fn is_improvement_unavailable(error: &anyhow::Error) -> bool {
    error.downcast_ref::<EngineError>().is_some_and(|refusal| {
        refusal.status == CONFLICT && refusal.code == IMPROVEMENT_UNAVAILABLE_CODE
    })
}

impl Client {
    pub async fn list_sub_agents(&self, session_id: &str) -> Result<Vec<SubAgentRun>> {
        self.list(
            &session_path(session_id, "/sub-agents"),
            &[],
            "listSubAgents",
        )
        .await
    }

    pub async fn list_trigger_results(&self, session_id: &str) -> Result<Vec<ListedTriggerResult>> {
        self.list(
            &session_path(session_id, "/trigger-results"),
            &[],
            "listTriggerResults",
        )
        .await
    }

    pub async fn start_improvement(
        &self,
        session_id: &str,
        request: &TurnRequest<'_>,
    ) -> Result<TurnAccepted> {
        decode(
            self.request(
                reqwest::Method::POST,
                &session_path(session_id, "/improvements"),
            )
            .json(&self.turn_body(request))
            .idempotent(),
            "startImprovement",
        )
        .await
    }

    pub async fn list_lessons(&self) -> Result<Vec<HarnessLesson>> {
        self.list("/lessons", &[], "listLessons").await
    }

    pub async fn keep_lesson(&self, lesson_id: &str) -> Result<HarnessLesson> {
        decode(
            self.request(
                reqwest::Method::POST,
                &lesson_path(lesson_id, "/confirmation"),
            ),
            "keepLesson",
        )
        .await
    }

    pub async fn discard_lesson(&self, lesson_id: &str) -> Result<()> {
        accept(
            self.request(reqwest::Method::POST, &lesson_path(lesson_id, "/dismissal")),
            "discardLesson",
        )
        .await
    }

    pub async fn delete_lesson(&self, lesson_id: &str) -> Result<()> {
        accept(
            self.request(reqwest::Method::DELETE, &lesson_path(lesson_id, "")),
            "deleteLesson",
        )
        .await
    }

    pub async fn clear_lessons(&self) -> Result<u64> {
        decode::<LessonsCleared>(
            self.request(reqwest::Method::DELETE, "/lessons"),
            "clearLessons",
        )
        .await
        .map(|cleared| cleared.removed_count)
    }
}
