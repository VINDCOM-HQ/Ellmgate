use axum::response::{IntoResponse, Response};

pub(crate) fn response(kind: &'static str) -> Response {
    crate::api_errors::ApiError::not_found(kind).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::StatusCode;

    #[tokio::test]
    async fn names_the_missing_resource_in_the_error_envelope() {
        let response = response("session");
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        let body = axum::body::to_bytes(response.into_body(), 1024)
            .await
            .expect("body reads");
        let value: serde_json::Value = serde_json::from_slice(&body).expect("json body");
        assert_eq!(value["error"]["code"], "not_found");
        assert_eq!(value["error"]["message"], "Not found");
        assert_eq!(value["error"]["details"]["resource"], "session");
    }
}
