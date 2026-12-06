use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use ellmgate_gateway_api::catalogue::SkillList;

use crate::admin::AdminClient;
use crate::auth::AuthedUser;
use crate::error::Result;

pub async fn list_skills(
    authed: AuthedUser,
    State(admin): State<Arc<dyn AdminClient>>,
) -> Result<Json<SkillList>> {
    let data = admin.list_skills(&authed).await?;
    crate::routes::console_reply::decode::<SkillList>(data).map(Json)
}
