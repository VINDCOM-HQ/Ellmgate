use std::sync::Arc;

use async_trait::async_trait;
use uuid::Uuid;

use crate::admin::AdminClient;
use crate::error::Result;
use gateway_core::session_export::{
    SessionExportAuthorization, SessionExportDeletion, SessionExportPrincipal,
    SessionExportRegisterRequest, SessionExportRegistration,
};

#[async_trait]
pub trait ShareConsole: Send + Sync {
    async fn register(
        &self,
        request: &SessionExportRegisterRequest,
    ) -> Result<SessionExportRegistration>;

    async fn authorize(
        &self,
        export_id: Uuid,
        viewer: &SessionExportPrincipal,
    ) -> Result<Option<SessionExportAuthorization>>;

    async fn delete(
        &self,
        export_id: Uuid,
        actor: &SessionExportPrincipal,
    ) -> Result<SessionExportDeletion>;
}

#[async_trait]
impl ShareConsole for Arc<dyn AdminClient> {
    async fn register(
        &self,
        request: &SessionExportRegisterRequest,
    ) -> Result<SessionExportRegistration> {
        self.register_session_export(request).await
    }

    async fn authorize(
        &self,
        export_id: Uuid,
        viewer: &SessionExportPrincipal,
    ) -> Result<Option<SessionExportAuthorization>> {
        self.authorize_session_export(export_id, viewer).await
    }

    async fn delete(
        &self,
        export_id: Uuid,
        actor: &SessionExportPrincipal,
    ) -> Result<SessionExportDeletion> {
        self.delete_session_export(export_id, actor).await
    }
}
