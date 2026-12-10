use std::sync::OnceLock;

use crate::audit_sink_seam::{self, AuditSinkHooks, CommunityAuditSinkHooks};
use crate::bot_seam::{self, BotWorkerHooks, CommunityBotHooks};
use crate::device_report_seam::{self, CommunityDeviceReportHooks, DeviceReportHooks};
use crate::log_export_seam::{self, CommunityLogExportHooks, LogExportHooks};
use crate::office_render_seam::{self, CommunityOfficeRenderHooks, OfficeRenderHooks};
use crate::section_seam::{self, CommunityExtensionSections, ExtensionSectionHooks};
use crate::security_seam::{self, CommunitySecurityHooks, SecurityHooks};
use crate::tool_seam::{self, CommunityToolHooks, ExtensionToolHooks};

pub const COMMUNITY_EDITION: &str = "community";
pub const ENTERPRISE_EDITION: &str = "enterprise";
pub const EDITION_COMMAND: &str = "edition";

#[derive(Clone, Copy)]
pub struct EngineExtensions {
    pub bot: &'static dyn BotWorkerHooks,
    pub security: &'static dyn SecurityHooks,
    pub log_export: &'static dyn LogExportHooks,
    pub sections: &'static dyn ExtensionSectionHooks,
    pub tools: &'static dyn ExtensionToolHooks,
    pub device_reports: &'static dyn DeviceReportHooks,
    pub audit_sink: &'static dyn AuditSinkHooks,
    pub office_render: &'static dyn OfficeRenderHooks,
    pub edition: &'static str,
}

impl EngineExtensions {
    #[must_use]
    pub const fn community() -> Self {
        Self {
            bot: &CommunityBotHooks,
            security: &CommunitySecurityHooks,
            log_export: &CommunityLogExportHooks,
            sections: &CommunityExtensionSections,
            tools: &CommunityToolHooks,
            device_reports: &CommunityDeviceReportHooks,
            audit_sink: &CommunityAuditSinkHooks,
            office_render: &CommunityOfficeRenderHooks,
            edition: COMMUNITY_EDITION,
        }
    }

    #[must_use]
    pub const fn with_bot(self, bot: &'static dyn BotWorkerHooks) -> Self {
        Self { bot, ..self }
    }

    #[must_use]
    pub const fn with_security(self, security: &'static dyn SecurityHooks) -> Self {
        Self { security, ..self }
    }

    #[must_use]
    pub const fn with_log_export(self, log_export: &'static dyn LogExportHooks) -> Self {
        Self { log_export, ..self }
    }

    #[must_use]
    pub const fn with_sections(self, sections: &'static dyn ExtensionSectionHooks) -> Self {
        Self { sections, ..self }
    }

    #[must_use]
    pub const fn with_tools(self, tools: &'static dyn ExtensionToolHooks) -> Self {
        Self { tools, ..self }
    }

    #[must_use]
    pub const fn with_device_reports(self, device_reports: &'static dyn DeviceReportHooks) -> Self {
        Self {
            device_reports,
            ..self
        }
    }

    #[must_use]
    pub const fn with_audit_sink(self, audit_sink: &'static dyn AuditSinkHooks) -> Self {
        Self { audit_sink, ..self }
    }

    #[must_use]
    pub const fn with_office_render(self, office_render: &'static dyn OfficeRenderHooks) -> Self {
        Self {
            office_render,
            ..self
        }
    }

    #[must_use]
    pub const fn with_edition(self, edition: &'static str) -> Self {
        Self { edition, ..self }
    }

    pub(crate) fn install(self) {
        bot_seam::install(self.bot);
        security_seam::install(self.security);
        log_export_seam::install(self.log_export);
        section_seam::install(self.sections);
        tool_seam::install(self.tools);
        device_report_seam::install(self.device_reports);
        audit_sink_seam::install(self.audit_sink);
        office_render_seam::install(self.office_render);
        let _ = EDITION.set(self.edition);
    }
}

static EDITION: OnceLock<&'static str> = OnceLock::new();

#[must_use]
pub fn edition() -> &'static str {
    EDITION.get().copied().unwrap_or(COMMUNITY_EDITION)
}

pub(crate) fn edition_requested(args: &[String]) -> bool {
    args.len() == 1 && args.first().map(String::as_str) == Some(EDITION_COMMAND)
}

#[cfg(test)]
#[path = "extensions_tests.rs"]
mod tests;
