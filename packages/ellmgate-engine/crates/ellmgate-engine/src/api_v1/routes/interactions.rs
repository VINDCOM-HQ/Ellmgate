use axum::extract::Path;
use axum::http::StatusCode;
use ellmgate_engine_api::approval::{
    ApprovalDecision, ApprovalDecisionKind, ApprovalRequest, QuestionPrompt, QuestionResponse,
};
use serde_json::json;

use crate::api_errors::{ApiError, ApiResult, ErrorCode};
use crate::api_v1::body::{Body, data_body};
use crate::api_v1::extract::V1Json;
use crate::api_v1::map::resources;
use crate::permission::{Reply, ReplyRefusal};

pub(crate) async fn list_approval_requests() -> Body<Vec<ApprovalRequest>> {
    let pending = crate::permission::list();
    data_body(pending.iter().map(resources::approval).collect())
}

fn reply_of(decision: &ApprovalDecision) -> Reply {
    match decision.decision {
        ApprovalDecisionKind::AllowOnce => Reply::Once,
        ApprovalDecisionKind::AllowAlways => Reply::Always,
        ApprovalDecisionKind::Deny => Reply::Reject(decision.message.clone()),
    }
}

fn refused(refusal: ReplyRefusal) -> ApiError {
    ApiError::coded(refusal.code(), refusal.status(), refusal.message())
}

pub(crate) async fn decide_approval(
    Path(approval_id): Path<String>,
    V1Json(decision): V1Json<ApprovalDecision>,
) -> ApiResult<StatusCode> {
    let automated = decision.automated.unwrap_or(false);
    crate::permission::reply(&approval_id, reply_of(&decision), automated).map_err(refused)?;
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn list_questions() -> Body<Vec<QuestionPrompt>> {
    let pending = crate::question::list();
    data_body(pending.iter().map(resources::question).collect())
}

pub(crate) async fn answer_question(
    Path(question_id): Path<String>,
    V1Json(response): V1Json<QuestionResponse>,
) -> ApiResult<StatusCode> {
    if crate::question::reply_registry(&question_id, json!(response.answers)) {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::new(ErrorCode::QuestionNotPending))
    }
}

pub(crate) async fn dismiss_question(Path(question_id): Path<String>) -> ApiResult<StatusCode> {
    if crate::question::reject_registry(&question_id) {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::new(ErrorCode::QuestionNotPending))
    }
}
