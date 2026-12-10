use std::sync::Arc;

use uuid::Uuid;

use crate::crypto::RootKek;
use crate::db::Db;
use crate::error::Result;
use crate::ids::TenantId;
use crate::usage_outbox::UsageOutbox;

pub async fn bound_deployment_tenant(db: &Db, kek: Arc<RootKek>) -> Result<TenantId> {
    let candidate = UsageOutbox::new(db.clone(), kek, TenantId::new(Uuid::new_v4()));
    if let Err(error) = candidate.bind_deployment().await {
        tracing::debug!(error = %error, "the test database already carries a deployment binding");
    }
    let bound: Uuid =
        sqlx::query_scalar("SELECT tenant_id FROM gateway_deployment_binding WHERE singleton")
            .fetch_one(db.pool())
            .await?;
    Ok(TenantId::new(bound))
}
