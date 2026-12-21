use ellmgate_engine_api::device_report::DeviceReportDetail;

use super::*;

fn detail(name: &str, value: &str) -> DeviceReportDetail {
    DeviceReportDetail {
        name: name.to_string(),
        value: value.to_string(),
    }
}

fn item(name: &str, category: &str, details: Vec<DeviceReportDetail>) -> DeviceReportItem {
    DeviceReportItem {
        id: String::from("server.ollama.api"),
        name: name.to_string(),
        category: category.to_string(),
        vendor: Some(String::from("Ollama")),
        version: Some(String::from("0.12.6")),
        details,
    }
}

fn report(status: DeviceReportStatus, items: Vec<DeviceReportItem>) -> DeviceReport {
    DeviceReport {
        kind: String::from(SHADOW_AI_REPORT_KIND),
        status,
        generated_at: Timestamp::from_millis(1_795_852_800_000),
        sent_at: Some(Timestamp::from_millis(1_795_852_860_000)),
        truncated: false,
        items,
    }
}

fn labelled<'a>(rows: &'a [Row], label: &str) -> Vec<&'a str> {
    rows.iter()
        .filter(|(_, row_label, _)| row_label == &format!("{SHADOW_AI_ROW_PREFIX} {label}"))
        .map(|(_, _, detail)| detail.as_str())
        .collect()
}

#[test]
fn nothing_is_shown_without_a_shadow_ai_report() {
    assert!(shadow_ai_rows(&[]).is_empty());
    let other = DeviceReport {
        kind: String::from("other_inventory"),
        ..report(DeviceReportStatus::Sent, Vec::new())
    };
    assert!(shadow_ai_rows(&[other]).is_empty());
}

#[test]
fn the_report_shows_when_it_was_scanned_and_sent() {
    let rows = shadow_ai_rows(&[report(DeviceReportStatus::Sent, Vec::new())]);
    assert_eq!(labelled(&rows, "scanned"), vec!["2026-11-28 08:00 UTC"]);
    assert_eq!(
        labelled(&rows, "report"),
        vec!["sent to the admin console 2026-11-28 08:01 UTC"]
    );
    assert_eq!(labelled(&rows, "found in"), vec!["nothing found"]);
}

#[test]
fn pending_refused_and_shortened_reports_say_so() {
    let pending = shadow_ai_rows(&[report(DeviceReportStatus::Pending, Vec::new())]);
    assert_eq!(labelled(&pending, "report"), vec!["waiting to be sent"]);
    let refused = DeviceReport {
        truncated: true,
        ..report(DeviceReportStatus::Refused, Vec::new())
    };
    assert_eq!(
        labelled(&shadow_ai_rows(&[refused]), "report"),
        vec!["not accepted by the admin console · shortened to fit"]
    );
}

#[test]
fn products_and_served_models_are_listed_by_name_only() {
    let server = item(
        "Ollama server",
        "local_model_server",
        vec![
            detail("serves", "llama3.2:3b"),
            detail("sha256", &"a".repeat(64)),
            detail("licence", "llama3.2"),
        ],
    );
    let model = item("qwen2.5:7b", "model_file", vec![detail("sizeBytes", "4")]);
    let rows = shadow_ai_rows(&[report(DeviceReportStatus::Sent, vec![server, model])]);
    assert_eq!(
        labelled(&rows, "·"),
        vec![
            "Ollama server (local model servers)",
            "qwen2.5:7b (model files)"
        ]
    );
    assert_eq!(labelled(&rows, "  serves"), vec!["llama3.2:3b"]);
    assert_eq!(
        labelled(&rows, "found in"),
        vec!["local model servers, model files"]
    );
    let text = format!("{rows:?}");
    assert!(!text.contains(&"a".repeat(64)));
    assert!(!text.contains("0.12.6"));
    assert!(!text.contains("Ollama\""));
}

#[test]
fn names_are_plain_text_without_control_or_escape_sequences() {
    let hostile = item(
        "Evil\u{1b}]8;;https://x.example\u{7}link\u{1b}[31m\r\nname\u{202e}",
        "unknown\u{1b}[2Jsource",
        vec![detail("serves", "model\u{0}\u{1b}[1mbold")],
    );
    let blank = item("\u{1b}[31m\u{7}", "cli_tool", Vec::new());
    let rows = shadow_ai_rows(&[report(DeviceReportStatus::Sent, vec![hostile, blank])]);
    assert_eq!(labelled(&rows, "·"), vec!["Evillink name (unknownsource)"]);
    assert_eq!(labelled(&rows, "  serves"), vec!["model bold"]);
    for (_, label, detail) in &rows {
        assert!(!label.chars().chain(detail.chars()).any(char::is_control));
    }
}

#[test]
fn the_status_list_shows_the_shadow_ai_rows_after_the_local_rows() {
    use crate::dialog::Overlay;
    use crate::state::{AppEvent, AppState, ListKind, ListRow};

    let engine_row = (
        String::new(),
        String::from("engine version"),
        String::from("1.0.0"),
    );
    let loaded: Vec<ListRow> = std::iter::once(engine_row)
        .chain(shadow_ai_rows(&[report(
            DeviceReportStatus::Sent,
            vec![item("Ollama CLI", "cli_tool", Vec::new())],
        )]))
        .map(ListRow::from)
        .collect();
    let mut app = AppState::new();
    app.apply(AppEvent::ListLoaded(ListKind::Status, loaded));
    let Some(Overlay::List { picker, .. }) = &app.overlay else {
        panic!("the status list opens");
    };
    let labels: Vec<&str> = picker
        .items
        .iter()
        .map(|item| item.label.as_str())
        .collect();
    let configuration = labels.iter().position(|label| *label == "configuration");
    let discovery = labels
        .iter()
        .position(|label| *label == "shadow ai discovery");
    assert!(configuration < discovery && discovery.is_some());
    assert!(
        picker
            .items
            .iter()
            .any(|item| item.detail == "Ollama CLI (command line tools)")
    );
}

#[test]
fn the_agent_mcp_plugin_and_key_sources_have_names() {
    let rows = shadow_ai_rows(&[report(
        DeviceReportStatus::Sent,
        vec![
            item("Claude Code", "ai_agent", Vec::new()),
            item("Docs", "mcp_server", Vec::new()),
            item("Release skill", "agent_plugin", Vec::new()),
            item("OpenAI API key", "api_key", Vec::new()),
        ],
    )]);
    assert_eq!(
        labelled(&rows, "found in"),
        vec!["AI agents, MCP servers, agent plugins, AI API keys"]
    );
}
