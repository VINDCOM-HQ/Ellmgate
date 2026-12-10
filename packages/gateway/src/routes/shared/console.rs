use std::sync::Arc;

use async_trait::async_trait;
use uuid::Uuid;

use crate::admin::AdminClient;
use crate::error::Result;
use gateway_core::session_export::{
    SessionExportAudienceChange, SessionExportAudienceView, SessionExportAuthorization,
    SessionExportDeletion, SessionExportPrincipal, SessionExportRegisterRequest,
    SessionExportRegistration, ShareGrants,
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

    async fn access(
        &self,
        export_id: Uuid,
        owner: &SessionExportPrincipal,
    ) -> Result<Option<SessionExportAudienceView>>;

    async fn update_access(
        &self,
        export_id: Uuid,
        owner: &SessionExportPrincipal,
        audience: &ShareGrants,
    ) -> Result<SessionExportAudienceChange>;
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

    async fn access(
        &self,
        export_id: Uuid,
        owner: &SessionExportPrincipal,
    ) -> Result<Option<SessionExportAudienceView>> {
        self.session_export_access(export_id, owner).await
    }

    async fn update_access(
        &self,
        export_id: Uuid,
        owner: &SessionExportPrincipal,
        audience: &ShareGrants,
    ) -> Result<SessionExportAudienceChange> {
        self.update_session_export_access(export_id, owner, audience)
            .await
    }
}
