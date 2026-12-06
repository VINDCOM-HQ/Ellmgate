use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use ellmgate_gateway_api::common::Data;
use ellmgate_gateway_api::personas::{PersonaPermissionRule, SelectablePersona};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use crate::admin::AdminClient;
use crate::auth::AuthedUser;
use crate::error::Result;

#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct ConsolePersona {
    name: String,
    description: Option<String>,
    mode: Option<String>,
    hidden: bool,
    enabled: bool,
    #[serde(default)]
    permission: BTreeMap<String, PersonaPermissionRule>,
    color: Option<String>,
}

impl From<ConsolePersona> for SelectablePersona {
    fn from(persona: ConsolePersona) -> Self {
        Self {
            name: persona.name,
            description: persona.description,
            mode: persona.mode,
            hidden: persona.hidden,
            enabled: persona.enabled,
            permission: persona.permission,
            color: persona.color,
        }
    }
}

pub async fn list_selectable(
    authed: AuthedUser,
    State(admin): State<Arc<dyn AdminClient>>,
) -> Result<Json<Data<Vec<SelectablePersona>>>> {
    let reply = admin.selectable_personas(&authed).await?;
    crate::routes::console_reply::decode::<Vec<ConsolePersona>>(reply)
        .map(|personas| personas.into_iter().map(SelectablePersona::from).collect())
        .map(crate::routes::house_reply::data)
}
