use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::response::IntoResponse;
use ellmgate_gateway_api::integration_keys::{
    IDEMPOTENCY_KEY_HEADER, IntegrationKeyRotationDue, MAX_ROTATION_OVERLAP_SECONDS,
    MIN_SELF_ROTATION_OVERLAP_SECONDS, RotateIntegrationKeyRequest, RotatedIntegrationKey,
    valid_idempotency_key,
};

use crate::admin::AdminClient;
use crate::auth_context::{AuthContext, hash_integration_token};
use crate::error::{BadRequestInfo, GatewayError, Result, gateway_response};

fn checked_overlap(overlap_seconds: u32) -> Result<u32> {
    if !(MIN_SELF_ROTATION_OVERLAP_SECONDS..=MAX_ROTATION_OVERLAP_SECONDS)
        .contains(&overlap_seconds)
    {
        return Err(GatewayError::BadRequest(BadRequestInfo::with_param(
            "overlapSeconds must be a whole number of seconds from 1 to 86400",
            "overlapSeconds",
        )));
    }
    Ok(overlap_seconds)
}

fn idempotency_key(headers: &HeaderMap) -> Result<String> {
    headers
        .get(IDEMPOTENCY_KEY_HEADER)
        .and_then(|value| value.to_str().ok())
        .filter(|value| valid_idempotency_key(value))
        .map(str::to_string)
        .ok_or_else(|| {
            GatewayError::BadRequest(BadRequestInfo::with_param(
                "an Idempotency-Key header of 16 to 128 URL-safe characters is required",
                "Idempotency-Key",
            ))
        })
}

fn current_hash(auth: &AuthContext, headers: &HeaderMap) -> Result<String> {
    if !auth.is_integration() {
        return Err(GatewayError::Unauthenticated);
    }
    let bearer =
        crate::request_facts::bearer_token(headers).ok_or(GatewayError::Unauthenticated)?;
    Ok(hash_integration_token(bearer))
}

pub async fn rotation_due(
    auth: AuthContext,
    State(admin): State<Arc<dyn AdminClient>>,
    headers: HeaderMap,
) -> impl IntoResponse {
    gateway_response(
        rotation_due_inner(auth, admin, headers).await,
        gateway_core::error_family::ErrorFamily::House,
    )
}

async fn rotation_due_inner(
    auth: AuthContext,
    admin: Arc<dyn AdminClient>,
    headers: HeaderMap,
) -> Result<axum::response::Response> {
    let due = admin
        .integration_rotation_due(&current_hash(&auth, &headers)?)
        .await?;
    Ok(crate::routes::house_reply::data(IntegrationKeyRotationDue {
        due: due.due,
        due_at: due.due_at,
    })
    .into_response())
}

pub async fn rotate(
    auth: AuthContext,
    State(admin): State<Arc<dyn AdminClient>>,
    headers: HeaderMap,
    Json(body): Json<RotateIntegrationKeyRequest>,
) -> impl IntoResponse {
    gateway_response(
        rotate_inner(auth, admin, headers, body).await,
        gateway_core::error_family::ErrorFamily::House,
    )
}

async fn rotate_inner(
    auth: AuthContext,
    admin: Arc<dyn AdminClient>,
    headers: HeaderMap,
    body: RotateIntegrationKeyRequest,
) -> Result<axum::response::Response> {
    let token_hash = current_hash(&auth, &headers)?;
    let key = idempotency_key(&headers)?;
    let overlap_seconds = checked_overlap(body.overlap_seconds)?;
    let rotated = admin
        .rotate_integration_key_self(&token_hash, overlap_seconds, &key)
        .await?;
    Ok((
        axum::http::StatusCode::OK,
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        crate::routes::house_reply::data(RotatedIntegrationKey {
            plaintext_token: rotated.plaintext_token,
        }),
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::{
        MAX_ROTATION_OVERLAP_SECONDS, MIN_SELF_ROTATION_OVERLAP_SECONDS,
        RotateIntegrationKeyRequest, checked_overlap, idempotency_key,
    };
    use crate::error::GatewayError;
    use axum::http::{HeaderMap, HeaderValue};

    #[test]
    fn the_idempotency_key_header_is_required_and_bounded() {
        let mut headers = HeaderMap::new();
        assert!(matches!(
            idempotency_key(&headers),
            Err(GatewayError::BadRequest(_))
        ));
        headers.insert("idempotency-key", HeaderValue::from_static("short"));
        assert!(matches!(
            idempotency_key(&headers),
            Err(GatewayError::BadRequest(_))
        ));
        headers.insert(
            "idempotency-key",
            HeaderValue::from_static("0b6f3c1e-2d4a-4f5b-8c7d-9e0f1a2b3c4d"),
        );
        assert_eq!(
            idempotency_key(&headers).ok().as_deref(),
            Some("0b6f3c1e-2d4a-4f5b-8c7d-9e0f1a2b3c4d")
        );
    }

    #[test]
    fn an_overlap_above_the_maximum_is_a_bad_request_not_an_authentication_failure() {
        assert!(matches!(
            checked_overlap(MAX_ROTATION_OVERLAP_SECONDS),
            Ok(MAX_ROTATION_OVERLAP_SECONDS)
        ));
        assert!(matches!(
            checked_overlap(MAX_ROTATION_OVERLAP_SECONDS + 1),
            Err(GatewayError::BadRequest(_))
        ));
    }

    #[test]
    fn an_overlap_of_zero_is_refused_like_the_console_refuses_it() {
        assert!(matches!(
            checked_overlap(0),
            Err(GatewayError::BadRequest(_))
        ));
        assert!(matches!(
            checked_overlap(MIN_SELF_ROTATION_OVERLAP_SECONDS),
            Ok(MIN_SELF_ROTATION_OVERLAP_SECONDS)
        ));
        let omitted: RotateIntegrationKeyRequest = serde_json::from_str("{}").unwrap();
        assert!(matches!(
            checked_overlap(omitted.overlap_seconds),
            Err(GatewayError::BadRequest(_))
        ));
    }

    #[test]
    fn rotate_body_reads_camel_case_overlap_and_rejects_unknown_fields() {
        let parsed: RotateIntegrationKeyRequest =
            serde_json::from_str(r#"{"overlapSeconds":1800}"#).unwrap();
        assert_eq!(parsed.overlap_seconds, 1800);
        assert!(
            serde_json::from_str::<RotateIntegrationKeyRequest>(r#"{"overlap_seconds":1800}"#)
                .is_err()
        );
        assert!(
            serde_json::from_str::<RotateIntegrationKeyRequest>(
                r#"{"overlapSeconds":1800,"requestId":"11111111-1111-4111-8111-111111111111"}"#
            )
            .is_err()
        );
    }
}
