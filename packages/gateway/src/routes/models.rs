use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::response::IntoResponse;
use ellmgate_gateway_api::ChatProvider;

use crate::admin::AdminClient;
use crate::auth_context::AuthContext;
use crate::error::{GatewayError, Result, gateway_response};
use crate::routes::chat::resolve_model;
use crate::routes::compat::{self, openai_model_object};

pub async fn list_models(
    auth: AuthContext,
    State(admin): State<Arc<dyn AdminClient>>,
) -> impl IntoResponse {
    gateway_response(
        list_models_inner(auth, admin).await,
        gateway_core::error_family::ErrorFamily::OpenAi,
    )
}

async fn list_models_inner(
    auth: AuthContext,
    admin: Arc<dyn AdminClient>,
) -> Result<axum::response::Response> {
    let models = admin.allowed_models(&auth).await?;
    Ok(Json(crate::routes::compat::openai_models_list(&models)).into_response())
}

pub async fn list_providers(
    auth: AuthContext,
    State(admin): State<Arc<dyn AdminClient>>,
) -> impl IntoResponse {
    gateway_response(
        list_providers_inner(auth, admin).await,
        gateway_core::error_family::ErrorFamily::House,
    )
}

pub async fn get_model(
    auth: AuthContext,
    State(admin): State<Arc<dyn AdminClient>>,
    Path(model_path): Path<String>,
) -> impl IntoResponse {
    gateway_response(
        get_model_inner(auth, admin, model_path).await,
        gateway_core::error_family::ErrorFamily::OpenAi,
    )
}

async fn get_model_inner(
    auth: AuthContext,
    admin: Arc<dyn AdminClient>,
    model_path: String,
) -> Result<axum::response::Response> {
    let models = admin.allowed_models(&auth).await?;
    let (provider_id, model_id) = compat::split_provider_model(&model_path);
    let selected =
        resolve_model(&models, &model_id, provider_id.as_deref()).ok_or(GatewayError::NotFound)?;
    Ok(Json(openai_model_object(
        &selected.provider_id,
        &selected.model_id,
    ))
    .into_response())
}

async fn list_providers_inner(
    auth: AuthContext,
    admin: Arc<dyn AdminClient>,
) -> Result<axum::response::Response> {
    let listed: Vec<ChatProvider> = admin
        .chat_providers(&auth)
        .await?
        .into_iter()
        .map(crate::admin::ConsoleChatProvider::into_listed)
        .collect();
    Ok(crate::routes::house_reply::data(listed).into_response())
}

#[cfg(test)]
#[path = "models_tests.rs"]
mod tests;
