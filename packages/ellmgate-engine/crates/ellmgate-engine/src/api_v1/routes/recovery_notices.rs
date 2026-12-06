use axum::response::{IntoResponse, Response};
use ellmgate_engine_api::recovery_notice::RecoveryNotice;

use crate::api_errors::{ApiError, ErrorCode};
use crate::api_v1::body::data_body;

pub(crate) async fn claim_recovery_notices() -> Response {
    let root = crate::recovery_notices::notices_root();
    match crate::blocking::spawn_blocking(move || crate::recovery_notices::claim_in(&root)).await {
        Ok(Ok(notices)) => data_body::<Vec<RecoveryNotice>>(notices).into_response(),
        Ok(Err(_)) | Err(_) => {
            tracing::warn!(
                event = "recovery_notices_unavailable",
                "the local data recovery notices could not be read"
            );
            ApiError::new(ErrorCode::InternalError).into_response()
        }
    }
}
