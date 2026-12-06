use std::sync::Arc;

use uuid::Uuid;

use crate::admin::{AdminClient, SessionCryptoAction, SessionCryptoAuditEvent};
use crate::ids::UserId;
use crate::routes::chat::CallerMeta;
use crate::sealed_content_ops::SealedContentReport;

pub(crate) struct SessionCryptoAudit<'a> {
    pub(crate) subject_user: UserId,
    pub(crate) actor_user: UserId,
    pub(crate) request_id: Uuid,
    pub(crate) action: SessionCryptoAction,
    pub(crate) initiated_by: &'a str,
    pub(crate) operator_email: Option<String>,
    pub(crate) caller: Option<&'a CallerMeta>,
    pub(crate) reason: Option<String>,
    pub(crate) report: Option<&'a SealedContentReport>,
    pub(crate) sessions_purged: u32,
    pub(crate) purged_session_ids: &'a [Uuid],
}

pub(crate) async fn audit_session_crypto(
    admin: &Arc<dyn AdminClient>,
    audit: SessionCryptoAudit<'_>,
) {
    let SessionCryptoAudit {
        subject_user,
        actor_user,
        request_id,
        action,
        initiated_by,
        operator_email,
        caller,
        reason,
        report,
        sessions_purged,
        purged_session_ids,
    } = audit;
    let (
        sessions_scanned,
        sessions_affected,
        messages_unavailable,
        folders_affected,
        folders_scanned,
    ) = match report {
        Some(r) => (
            r.sessions_scanned,
            r.sessions_affected,
            r.messages_unavailable,
            r.folders_affected,
            r.folders_scanned,
        ),
        None => (0, 0, 0, 0, 0),
    };

    let (session_ids_sample, session_ids_truncated) = if purged_session_ids.is_empty() {
        match report {
            Some(r) => (r.affected_session_ids.clone(), r.session_ids_truncated),
            None => (Vec::new(), false),
        }
    } else {
        (
            purged_session_ids.iter().copied().take(50).collect(),
            purged_session_ids.len() > 50,
        )
    };

    let event = SessionCryptoAuditEvent {
        subject_user_id: subject_user,
        actor_user_id: actor_user,
        request_id,
        action,
        initiated_by: initiated_by.to_string(),
        operator_email,
        ip_address: caller.and_then(|c| c.ip.clone()),
        user_agent: caller.and_then(|c| c.user_agent.clone()),
        reason,
        sessions_scanned,
        sessions_affected,
        sessions_purged,
        messages_unavailable,
        folders_scanned,
        folders_affected,
        attachments_unavailable: report.map(|r| r.attachments_unavailable).unwrap_or(0),
        session_ids_sample,
        session_ids_truncated,
    };

    if let Err(error) = admin.post_session_crypto_audit(event).await {
        tracing::error!(error = %error, "session crypto audit post failed");
    }
}
