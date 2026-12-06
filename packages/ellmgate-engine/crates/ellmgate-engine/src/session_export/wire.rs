use ellmgate_engine_api::Timestamp;
use ellmgate_engine_api::session_export::{
    ExportPurpose, SessionExportAudienceFlags, SessionExportPolicy, SessionExportPolicyStatus,
    SessionExportPreview, SessionExportRedaction, SessionExportStats,
    ToolOutputMode as WireToolOutput,
};
use serde::Serialize;

use super::build::Built;
use super::bundle::Bundle;
use super::policy::{Policy, Purpose, ToolOutputMode};
use super::share::Audience;

fn wire_tool_output(mode: ToolOutputMode) -> WireToolOutput {
    match mode {
        ToolOutputMode::Truncated => WireToolOutput::Truncated,
        ToolOutputMode::None => WireToolOutput::None,
    }
}

fn wire_purpose(purpose: Purpose) -> ExportPurpose {
    match purpose {
        Purpose::Colleague => ExportPurpose::Colleague,
        Purpose::Support => ExportPurpose::Support,
        Purpose::Archive => ExportPurpose::Archive,
    }
}

pub(crate) fn policy_status(policy: &Policy, available: bool) -> SessionExportPolicyStatus {
    SessionExportPolicyStatus {
        policy: SessionExportPolicy {
            enabled: policy.enabled,
            max_bundle_bytes: policy.max_bundle_bytes,
            default_ttl_days: u64::from(policy.default_ttl_days),
            max_ttl_days: u64::from(policy.max_ttl_days),
            allowed_purposes: policy
                .allowed_purposes
                .iter()
                .copied()
                .map(wire_purpose)
                .collect(),
            audience: SessionExportAudienceFlags {
                users: policy.audience.users,
                roles: policy.audience.roles,
                departments: policy.audience.departments,
                include_sub_departments: policy.audience.include_sub_departments,
            },
            support_role_ids: policy.support_role_ids.clone(),
            include_reasoning: policy.include_reasoning,
            tool_output: wire_tool_output(policy.tool_output),
            secret_handling: policy.secret_handling.clone(),
            owner_can_delete: policy.owner_can_delete,
            admin_content_access: policy.admin_content_access.clone(),
        },
        available,
    }
}

pub(crate) struct PreviewParts<'a> {
    pub expires_at_ms: u64,
    pub built: &'a Built,
    pub policy: &'a Policy,
}

pub(crate) fn preview_without_id(parts: PreviewParts<'_>) -> SessionExportPreview {
    let bundle = &parts.built.bundle;
    SessionExportPreview {
        preview_id: String::new(),
        expires_at: Timestamp::from_millis(parts.expires_at_ms),
        title: bundle.session.title.clone(),
        bytes: u64::try_from(parts.built.canonical.text.len()).unwrap_or(u64::MAX),
        stats: SessionExportStats {
            messages: bundle.stats.messages,
            parts: bundle.stats.parts,
            tool_calls: bundle.stats.tool_calls,
            diffs: bundle.stats.diffs,
            duration_ms: bundle.stats.duration_ms,
        },
        redaction: SessionExportRedaction {
            scanner: bundle.redaction.scanner.clone(),
            version: bundle.redaction.version.clone(),
            counts: bundle.redaction.counts.clone(),
            total: parts.built.redaction_total,
        },
        includes_reasoning: parts.policy.include_reasoning,
        tool_output: wire_tool_output(parts.policy.tool_output),
        truncated_tool_outputs: parts.built.truncated_tool_outputs,
        omitted_attachments: parts.built.omitted_attachments,
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ShareRequest<'a> {
    pub purpose: Purpose,
    pub audience: &'a Audience,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ttl_days: Option<u32>,
}

#[derive(Debug, Serialize)]
pub(crate) struct SessionExportUpload<'a> {
    pub bundle: &'a Bundle,
    pub share: ShareRequest<'a>,
}
