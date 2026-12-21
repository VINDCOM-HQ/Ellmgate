use super::*;
use ellmgate_client::{
    ExportAccess, ExportScope, SessionExportAudienceDepartment, SessionExportAudienceRole,
    SessionExportList, SessionExportStatus, SessionExportSummary, ToolOutputMode,
};

fn policy(purposes: Vec<ExportPurpose>) -> SessionExportPolicy {
    SessionExportPolicy {
        enabled: true,
        max_bundle_bytes: 10_485_760,
        default_ttl_days: 30,
        max_ttl_days: 90,
        allowed_purposes: purposes,
        audience: SessionExportAudienceFlags {
            users: true,
            roles: true,
            departments: true,
            include_sub_departments: true,
        },
        support_role_ids: Vec::new(),
        include_reasoning: false,
        tool_output: ToolOutputMode::Truncated,
        secret_handling: String::from("redact"),
        owner_can_delete: true,
        admin_content_access: String::from("full"),
    }
}

fn dialog(purposes: Vec<ExportPurpose>) -> ShareDialog {
    ShareDialog::new(
        String::from("ses_1"),
        String::from("Fix the parser"),
        &policy(purposes),
    )
}

fn search() -> SessionExportAudienceCandidates {
    SessionExportAudienceCandidates {
        users: vec![SessionExportAudienceUser {
            id: String::from("u1"),
            display_name: String::from("Alex"),
            email: String::from("alex@example.com"),
        }],
        roles: vec![SessionExportAudienceRole {
            id: String::from("r1"),
            name: String::from("Engineers"),
        }],
        departments: vec![SessionExportAudienceDepartment {
            id: String::from("d1"),
            name: String::from("Platform"),
            code: String::from("PLT"),
        }],
        support_roles: Vec::new(),
        audience: SessionExportAudienceFlags {
            users: true,
            roles: true,
            departments: true,
            include_sub_departments: true,
        },
    }
}

fn preview() -> SessionExportPreview {
    serde_json::from_value(serde_json::json!({
        "previewId": "0123456789abcdef0123456789abcdef",
        "expiresAt": "1970-01-01T00:00:00.001Z",
        "title": "Fix the parser",
        "bytes": 2048,
        "stats": { "messages": 4, "parts": 9, "toolCalls": 2, "diffs": 1, "durationMs": 120000 },
        "redaction": { "scanner": "dlp", "version": "1", "counts": { "jwt": 2 }, "total": 2 },
        "includesReasoning": false,
        "toolOutput": "truncated",
        "truncatedToolOutputs": 3,
        "omittedAttachments": 1
    }))
    .unwrap()
}

fn receipt() -> SessionExportReceipt {
    serde_json::from_value(serde_json::json!({
        "id": "0f8fad5b-d9cb-469f-a165-70867728950e",
        "expiresAt": "2026-11-07T00:00:00.000Z",
        "contentSha256": "9f2c1d0e8b7a6f5e4d3c2b1a09f8e7d6c5b4a39281706f5e4d3c2b1a0f9e8d7c",
        "redactionCounts": {},
        "injectionSuspected": false,
        "replayed": false
    }))
    .unwrap()
}

#[test]
fn only_allowed_purposes_are_offered_and_default_ttl_comes_from_policy() {
    let state = dialog(vec![ExportPurpose::Support]);
    assert_eq!(state.purposes, vec![ExportPurpose::Support]);
    assert_eq!(state.ttl_input, "30");
    assert_eq!(state.max_ttl_days, 90);
}

#[test]
fn colleague_flow_runs_purpose_audience_expiry_preview_confirm() {
    let mut state = dialog(vec![ExportPurpose::Colleague, ExportPurpose::Support]);
    assert_eq!(
        state.handle_key(KeyCode::Enter),
        ShareCommand::Search(String::new())
    );
    assert_eq!(state.step, ShareStep::Audience);

    assert_eq!(
        state.handle_key(KeyCode::Char('a')),
        ShareCommand::Search(String::from("a"))
    );
    state.apply_search("a", Ok(search()));
    assert_eq!(state.candidates.len(), 3);

    assert_eq!(state.handle_key(KeyCode::Enter), ShareCommand::None);
    assert_eq!(state.step, ShareStep::Audience);
    assert!(state.error.is_some());

    state.handle_key(KeyCode::Char(' '));
    state.handle_key(KeyCode::Down);
    state.handle_key(KeyCode::Down);
    state.handle_key(KeyCode::Char(' '));
    state.handle_key(KeyCode::Enter);
    assert_eq!(state.step, ShareStep::Expiry);

    state.handle_key(KeyCode::Backspace);
    state.handle_key(KeyCode::Backspace);
    state.handle_key(KeyCode::Char('1'));
    state.handle_key(KeyCode::Char('4'));
    assert_eq!(state.handle_key(KeyCode::Enter), ShareCommand::Preview);
    assert_eq!(state.step, ShareStep::Preview);
    assert!(state.loading);

    assert_eq!(state.handle_key(KeyCode::Enter), ShareCommand::None);
    state.apply_preview(Ok(preview()));
    let ShareCommand::Submit(request) = state.handle_key(KeyCode::Enter) else {
        panic!("confirm should submit the export");
    };
    assert_eq!(request.preview_id, "0123456789abcdef0123456789abcdef");
    assert_eq!(request.purpose, Some(ExportPurpose::Colleague));
    assert_eq!(request.ttl_days, Some(14));
    let audience = request
        .audience
        .unwrap_or_else(|| panic!("colleague shares name an audience"));
    assert_eq!(audience.users, Some(vec![String::from("u1")]));
    let departments = audience.departments.unwrap_or_default();
    assert_eq!(departments.len(), 1);
    assert!(!departments[0].include_sub_departments);
    assert_eq!(audience.access, Some(ExportAccess::View));

    state.apply_receipt(Ok(receipt()));
    assert_eq!(state.step, ShareStep::Done);
    assert_eq!(
        state.handle_key(KeyCode::Char('c')),
        ShareCommand::Copy(String::from("0f8fad5b-d9cb-469f-a165-70867728950e"))
    );
    assert_eq!(state.handle_key(KeyCode::Enter), ShareCommand::Close);
}

#[test]
fn extending_a_department_audience_requires_a_choice_and_current_permission() {
    let mut state = dialog(vec![ExportPurpose::Colleague]);
    state.handle_key(KeyCode::Enter);
    state.apply_search("", Ok(search()));
    state.cursor = 2;
    state.handle_key(KeyCode::Char(' '));
    assert!(state.can_include_sub_departments());
    state.handle_key(KeyCode::Tab);
    assert!(state.build_audience().departments.unwrap_or_default()[0].include_sub_departments);
    let mut restricted = search();
    restricted.audience.include_sub_departments = false;
    state.apply_search("", Ok(restricted));
    state.handle_key(KeyCode::Tab);
    assert!(!state.build_audience().departments.unwrap_or_default()[0].include_sub_departments);
}

#[test]
fn support_purpose_skips_the_audience_and_sends_it_empty() {
    let mut state = dialog(vec![ExportPurpose::Colleague, ExportPurpose::Support]);
    state.handle_key(KeyCode::Down);
    assert_eq!(state.purpose(), ExportPurpose::Support);
    assert_eq!(state.handle_key(KeyCode::Enter), ShareCommand::None);
    assert_eq!(state.step, ShareStep::Expiry);
    state.handle_key(KeyCode::Enter);
    state.apply_preview(Ok(preview()));
    let ShareCommand::Submit(request) = state.handle_key(KeyCode::Enter) else {
        panic!("support share should submit");
    };
    assert_eq!(request.purpose, Some(ExportPurpose::Support));
    assert_eq!(
        request.audience,
        Some(ellmgate_client::view_audience(
            Vec::new(),
            Vec::new(),
            Vec::new()
        ))
    );
    assert_eq!(
        serde_json::to_value(&request).unwrap_or_default()["audience"],
        serde_json::json!({ "users": [], "roles": [], "departments": [], "access": "view" })
    );
    state.apply_receipt(Ok(receipt()));
    assert_eq!(state.step, ShareStep::Done);
    let mut back = dialog(vec![ExportPurpose::Support]);
    back.handle_key(KeyCode::Enter);
    back.handle_key(KeyCode::Esc);
    assert_eq!(back.step, ShareStep::Purpose);
}

#[test]
fn the_audience_step_has_no_import_access_toggle() {
    let mut state = dialog(vec![ExportPurpose::Colleague]);
    state.handle_key(KeyCode::Enter);
    state.apply_search("", Ok(search()));
    state.handle_key(KeyCode::Char(' '));
    assert_eq!(state.handle_key(KeyCode::Tab), ShareCommand::None);
    assert!(state.error.is_none());
    assert_eq!(state.build_audience().access, Some(ExportAccess::View));
}

#[test]
fn expiry_is_clamped_to_the_policy_maximum() {
    let mut state = dialog(vec![ExportPurpose::Archive]);
    state.handle_key(KeyCode::Enter);
    assert_eq!(state.step, ShareStep::Audience);
    state.handle_key(KeyCode::Enter);
    assert_eq!(state.step, ShareStep::Expiry);
    state.handle_key(KeyCode::Enter);
    assert_eq!(state.step, ShareStep::Preview);
    state.handle_key(KeyCode::Esc);
    assert_eq!(state.step, ShareStep::Expiry);
    state.ttl_input = String::from("91");
    assert_eq!(state.handle_key(KeyCode::Enter), ShareCommand::None);
    assert!(state.error.is_some());
    state.handle_key(KeyCode::Up);
    assert_eq!(state.ttl_input, "90");
    state.ttl_input = String::from("1");
    state.handle_key(KeyCode::Down);
    assert_eq!(state.ttl_input, "1");
    state.handle_key(KeyCode::Char('x'));
    assert_eq!(state.ttl_input, "1");
}

#[test]
fn stale_search_results_are_ignored() {
    let mut state = dialog(vec![ExportPurpose::Colleague]);
    state.handle_key(KeyCode::Enter);
    state.handle_key(KeyCode::Char('a'));
    state.handle_key(KeyCode::Char('l'));
    state.apply_search("a", Ok(search()));
    assert!(state.candidates.is_empty());
    state.apply_search("al", Ok(search()));
    assert_eq!(state.candidates.len(), 3);
}

#[test]
fn an_expired_preview_forces_a_fresh_preview() {
    let mut state = dialog(vec![ExportPurpose::Archive]);
    state.handle_key(KeyCode::Enter);
    assert_eq!(state.step, ShareStep::Audience);
    state.handle_key(KeyCode::Enter);
    assert_eq!(state.step, ShareStep::Expiry);
    state.handle_key(KeyCode::Enter);
    state.apply_preview(Ok(preview()));
    state.handle_key(KeyCode::Enter);
    state.apply_receipt(Err(SessionExportError::from_body(
        410,
        br#"{"error":{"code":"preview_expired","message":"expired","status":410}}"#,
    )));
    assert!(state.preview.is_none());
    assert!(state.error.is_some());
    assert_eq!(state.handle_key(KeyCode::Enter), ShareCommand::Preview);
}

#[test]
fn preview_lines_report_stats_redactions_and_omissions() {
    let lines = preview_lines(&preview());
    let joined = lines.join("\n");
    assert!(joined.contains("4 messages"));
    assert!(joined.contains("2 tool calls"));
    assert!(joined.contains("Redactions: 2 total (jwt 2)"));
    assert!(joined.contains("Reasoning: not included"));
    assert!(joined.contains("Tool outputs truncated: 3"));
    assert!(joined.contains("Attachments omitted: 1"));
    assert!(joined.contains("2.0 KB"));
    let receipt_text = receipt_lines(&receipt()).join("\n");
    assert!(receipt_text.contains("0f8fad5b-d9cb-469f-a165-70867728950e"));
    assert!(receipt_text.contains("2026-11-07"));
}

fn summary(id: &str, status: SessionExportStatus, revoke: bool) -> SessionExportSummary {
    let recorded =
        include_str!("../../../../sdk/contract/v1/exchanges/listSessionExports.mine.json");
    let exchange: serde_json::Value = serde_json::from_str(recorded).unwrap_or_default();
    let mut item: SessionExportSummary =
        serde_json::from_value(exchange["response"]["body"]["data"][0].clone())
            .unwrap_or_else(|error| panic!("recorded summary: {error}"));
    item.id = id.to_string();
    item.title = String::from("Parser fix");
    item.owner = None;
    item.status = status;
    item.expires_at = String::from("2026-10-31T00:00:00.000Z");
    item.permissions.revoke = revoke;
    item
}

fn page(items: Vec<SessionExportSummary>) -> SessionExportList {
    SessionExportList {
        data: items,
        next_cursor: None,
    }
}

#[test]
fn exports_panel_switches_tabs_and_confirms_actions() {
    let mut panel = ExportsPanel::new();
    panel.apply_list(
        ExportScope::Mine,
        Ok(page(vec![
            summary("a", SessionExportStatus::Live, true),
            summary("b", SessionExportStatus::Revoked, true),
        ])),
    );
    assert_eq!(panel.items.len(), 2);
    assert_eq!(panel.handle_key(KeyCode::Char('r')), ExportsCommand::None);
    assert!(matches!(panel.confirm, Some(ExportsConfirm::Revoke { .. })));
    assert_eq!(panel.handle_key(KeyCode::Esc), ExportsCommand::None);
    assert!(panel.confirm.is_none());
    assert_eq!(panel.handle_key(KeyCode::Char('i')), ExportsCommand::None);
    assert_eq!(panel.handle_key(KeyCode::Enter), ExportsCommand::None);
    assert!(panel.confirm.is_none());
    panel.handle_key(KeyCode::Down);
    panel.handle_key(KeyCode::Char('r'));
    assert!(panel.confirm.is_none());
    assert!(panel.error.is_some());
    assert_eq!(
        panel.handle_key(KeyCode::Tab),
        ExportsCommand::Load(ExportScope::Shared)
    );
    assert!(panel.items.is_empty());
    panel.apply_list(
        ExportScope::Mine,
        Ok(page(vec![summary("c", SessionExportStatus::Live, true)])),
    );
    assert!(panel.items.is_empty());
    assert_eq!(panel.handle_key(KeyCode::Esc), ExportsCommand::Close);
}

#[test]
fn revoke_success_reloads_the_current_tab() {
    let mut panel = ExportsPanel::new();
    panel.apply_list(
        ExportScope::Mine,
        Ok(page(vec![summary("a", SessionExportStatus::Live, true)])),
    );
    panel.handle_key(KeyCode::Char('r'));
    assert_eq!(
        panel.handle_key(KeyCode::Enter),
        ExportsCommand::Revoke(String::from("a"))
    );
    assert_eq!(
        panel.apply_revoke(Ok(())),
        ExportsCommand::Load(ExportScope::Mine)
    );
}

#[test]
fn row_columns_and_dates_render_compactly() {
    let columns = ExportsPanel::row_columns(&summary("a", SessionExportStatus::Live, false));
    assert_eq!(columns[0], "Parser fix");
    assert_eq!(columns[2], "colleague");
    assert_eq!(columns[3], "live");
    assert_eq!(columns[4], "2026-10-31");
    assert_eq!(columns[1], "unknown");
    assert_eq!(short_date("2026-11-07T00:00:00.000Z"), "2026-11-07");
}

#[test]
fn audience_kinds_the_policy_switches_off_are_never_offered() {
    let only_roles = SessionExportAudienceCandidates {
        audience: SessionExportAudienceFlags {
            users: false,
            roles: true,
            departments: false,
            include_sub_departments: false,
        },
        ..search()
    };
    let kinds: Vec<AudienceKind> = candidates_from_search(&only_roles)
        .into_iter()
        .map(|candidate| candidate.kind)
        .collect();
    assert_eq!(kinds, vec![AudienceKind::Role]);
    let everyone: Vec<AudienceKind> = candidates_from_search(&search())
        .into_iter()
        .map(|candidate| candidate.kind)
        .collect();
    assert_eq!(
        everyone,
        vec![
            AudienceKind::User,
            AudienceKind::Role,
            AudienceKind::Department
        ]
    );
}
