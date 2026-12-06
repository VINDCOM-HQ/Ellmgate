use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use uuid::Uuid;

use crate::admin::AdminClient;
use crate::auth::AuthedUser;
use crate::db::Db;
use crate::error::{ForbiddenReason, GatewayError, Result};
use crate::wiki_seam::{MemoryConsentRequest, WikiCaller, WikiExtension};
use ellmgate_gateway_api::wiki::{SessionMemoryConsent, SetSessionMemoryConsentRequest};

fn installed_wiki() -> Result<&'static dyn WikiExtension> {
    crate::extensions::current()
        .wiki
        .ok_or(GatewayError::Forbidden(
            ForbiddenReason::EnterpriseEditionRequired,
        ))
}

pub async fn set_memory_consent(
    authed: AuthedUser,
    State(db): State<Db>,
    State(admin): State<Arc<dyn AdminClient>>,
    Path(session_id): Path<Uuid>,
    Json(body): Json<SetSessionMemoryConsentRequest>,
) -> Result<Json<SessionMemoryConsent>> {
    let wiki = installed_wiki()?;
    let request = MemoryConsentRequest {
        caller: WikiCaller {
            authed: &authed,
            admin: admin.as_ref(),
        },
        db,
        session_id,
    };
    let data = wiki.set_memory_consent(request, body).await?;
    Ok(Json(SessionMemoryConsent { data }))
}

pub async fn get_memory_consent(
    authed: AuthedUser,
    State(db): State<Db>,
    State(admin): State<Arc<dyn AdminClient>>,
    Path(session_id): Path<Uuid>,
) -> Result<Json<SessionMemoryConsent>> {
    let wiki = installed_wiki()?;
    let request = MemoryConsentRequest {
        caller: WikiCaller {
            authed: &authed,
            admin: admin.as_ref(),
        },
        db,
        session_id,
    };
    let data = wiki.get_memory_consent(request).await?;
    Ok(Json(SessionMemoryConsent { data }))
}

#[cfg(test)]
#[path = "session_memory_consent_tests.rs"]
mod tests;
