use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use ellmgate_gateway_api::catalogue::ManagedCommandList;

use crate::admin::AdminClient;
use crate::auth::AuthedUser;
use crate::error::Result;

pub async fn list_commands(
    authed: AuthedUser,
    State(admin): State<Arc<dyn AdminClient>>,
) -> Result<Json<ManagedCommandList>> {
    let data = admin.list_commands(&authed).await?;
    crate::routes::console_reply::decode::<ManagedCommandList>(data).map(Json)
}
