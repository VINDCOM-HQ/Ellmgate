use super::*;

fn args(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| (*value).to_string()).collect()
}

#[test]
fn the_community_extensions_report_the_community_edition() {
    assert_eq!(EngineExtensions::community().edition, COMMUNITY_EDITION);
}

#[test]
fn builder_methods_replace_only_the_named_part() {
    let extensions = EngineExtensions::community().with_edition(ENTERPRISE_EDITION);
    assert_eq!(extensions.edition, ENTERPRISE_EDITION);
    assert_eq!(EngineExtensions::community().edition, COMMUNITY_EDITION);
}

#[test]
fn only_a_bare_edition_command_is_an_edition_request() {
    assert!(edition_requested(&args(&["edition"])));
    assert!(!edition_requested(&args(&[])));
    assert!(!edition_requested(&args(&["serve"])));
    assert!(!edition_requested(&args(&["edition", "extra"])));
    assert!(!edition_requested(&args(&["serve", "edition"])));
}

#[test]
fn an_uninstalled_process_reports_the_community_edition() {
    assert_eq!(edition(), COMMUNITY_EDITION);
}

#[test]
fn the_community_extensions_start_no_log_export() {
    let installed: *const dyn LogExportHooks = EngineExtensions::community().log_export;
    let community: *const dyn LogExportHooks = &CommunityLogExportHooks;
    assert!(std::ptr::addr_eq(installed, community));
}

#[test]
fn the_community_extensions_contribute_no_extension_section() {
    let installed: *const dyn ExtensionSectionHooks = EngineExtensions::community().sections;
    let community: *const dyn ExtensionSectionHooks = &CommunityExtensionSections;
    assert!(std::ptr::addr_eq(installed, community));
}

#[test]
fn with_sections_replaces_only_the_extension_sections() {
    static OTHER: CommunityExtensionSections = CommunityExtensionSections;
    let extensions = EngineExtensions::community().with_sections(&OTHER);
    let installed: *const dyn ExtensionSectionHooks = extensions.sections;
    let other: *const dyn ExtensionSectionHooks = &OTHER;
    assert!(std::ptr::addr_eq(installed, other));
    assert_eq!(extensions.edition, COMMUNITY_EDITION);
}

#[test]
fn the_community_extensions_pass_audit_records_to_no_sink() {
    let installed: *const dyn AuditSinkHooks = EngineExtensions::community().audit_sink;
    let community: *const dyn AuditSinkHooks = &CommunityAuditSinkHooks;
    assert!(std::ptr::addr_eq(installed, community));
}

#[test]
fn with_audit_sink_replaces_only_the_audit_sink() {
    static OTHER: CommunityAuditSinkHooks = CommunityAuditSinkHooks;
    let extensions = EngineExtensions::community().with_audit_sink(&OTHER);
    let installed: *const dyn AuditSinkHooks = extensions.audit_sink;
    let other: *const dyn AuditSinkHooks = &OTHER;
    assert!(std::ptr::addr_eq(installed, other));
    assert_eq!(extensions.edition, COMMUNITY_EDITION);
}

#[test]
fn the_community_extensions_render_no_documents() {
    let installed: *const dyn OfficeRenderHooks = EngineExtensions::community().office_render;
    let community: *const dyn OfficeRenderHooks = &CommunityOfficeRenderHooks;
    assert!(std::ptr::addr_eq(installed, community));
}

#[test]
fn with_office_render_replaces_only_the_document_renderer() {
    static OTHER: CommunityOfficeRenderHooks = CommunityOfficeRenderHooks;
    let extensions = EngineExtensions::community().with_office_render(&OTHER);
    let installed: *const dyn OfficeRenderHooks = extensions.office_render;
    let other: *const dyn OfficeRenderHooks = &OTHER;
    assert!(std::ptr::addr_eq(installed, other));
    assert_eq!(extensions.edition, COMMUNITY_EDITION);
}
