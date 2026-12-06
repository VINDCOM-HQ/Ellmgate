use axum::Json;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use ellmgate_engine_api::Data;
use serde::Serialize;

pub(crate) type Body<T> = Json<Data<T>>;

pub(crate) fn data_body<T>(value: T) -> Body<T> {
    Json(Data::new(value))
}

pub(crate) fn item_location(segments: &[&str]) -> String {
    segments
        .iter()
        .map(|segment| super::workspace_header::encode(segment))
        .fold(String::from("/api/v1"), |path, segment| {
            format!("{path}/{segment}")
        })
}

pub(crate) fn created<T: Serialize>(segments: &[&str], value: T) -> Response {
    (
        StatusCode::CREATED,
        [(header::LOCATION, item_location(segments))],
        data_body(value),
    )
        .into_response()
}
