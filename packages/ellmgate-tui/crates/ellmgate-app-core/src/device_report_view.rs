use ellmgate_engine_api::device_report::{DeviceReport, DeviceReportItem, DeviceReportStatus};
use ellmgate_engine_api::timestamp::Timestamp;

use crate::untrusted_text::plain_text;

pub const SHADOW_AI_REPORT_KIND: &str = "shadow_ai_inventory";
pub const SHADOW_AI_ROW_PREFIX: &str = "shadow ai";
const NAME_LIMIT: usize = 96;
const MAX_ROWS: usize = 600;
const SERVES_DETAIL: &str = "serves";

type Row = (String, String, String);

fn row(label: &str, detail: String) -> Row {
    (
        String::new(),
        format!("{SHADOW_AI_ROW_PREFIX} {label}"),
        detail,
    )
}

fn when(timestamp: Timestamp) -> String {
    timestamp
        .as_datetime()
        .format("%Y-%m-%d %H:%M UTC")
        .to_string()
}

fn status_text(report: &DeviceReport) -> String {
    let status = match report.status {
        DeviceReportStatus::Sent => "sent to the admin console",
        DeviceReportStatus::Pending => "waiting to be sent",
        DeviceReportStatus::Refused => "not accepted by the admin console",
    };
    let sent = report
        .sent_at
        .filter(|_| report.status == DeviceReportStatus::Sent)
        .map(|at| format!(" {}", when(at)))
        .unwrap_or_default();
    let truncated = if report.truncated {
        " · shortened to fit"
    } else {
        ""
    };
    format!("{status}{sent}{truncated}")
}

fn source_label(category: &str) -> Option<String> {
    let known = match category {
        "installed_app" => "installed apps",
        "cli_tool" => "command line tools",
        "local_model_server" => "local model servers",
        "ide_extension" => "IDE extensions",
        "browser_extension" => "browser extensions",
        "model_file" => "model files",
        "sdk_package" => "SDK packages",
        "ai_agent" => "AI agents",
        "mcp_server" => "MCP servers",
        "agent_plugin" => "agent plugins",
        "api_key" => "AI API keys",
        other => return plain_text(other, NAME_LIMIT),
    };
    Some(known.to_string())
}

fn sources(items: &[DeviceReportItem]) -> String {
    let mut labels: Vec<String> = Vec::new();
    for label in items.iter().filter_map(|item| source_label(&item.category)) {
        if !labels.contains(&label) {
            labels.push(label);
        }
    }
    if labels.is_empty() {
        String::from("nothing found")
    } else {
        labels.join(", ")
    }
}

fn item_rows(item: &DeviceReportItem) -> Vec<Row> {
    let Some(name) = plain_text(&item.name, NAME_LIMIT) else {
        return Vec::new();
    };
    let source = source_label(&item.category).unwrap_or_default();
    let served = item
        .details
        .iter()
        .filter(|detail| detail.name == SERVES_DETAIL)
        .filter_map(|detail| plain_text(&detail.value, NAME_LIMIT))
        .map(|model| row("  serves", model));
    std::iter::once(row("·", format!("{name} ({source})")))
        .chain(served)
        .collect()
}

pub fn shadow_ai_report(reports: &[DeviceReport]) -> Option<&DeviceReport> {
    reports
        .iter()
        .find(|report| report.kind == SHADOW_AI_REPORT_KIND)
}

pub fn shadow_ai_rows(reports: &[DeviceReport]) -> Vec<Row> {
    let Some(report) = shadow_ai_report(reports) else {
        return Vec::new();
    };
    let header = [
        row("discovery", String::from("on for this device")),
        row("scanned", when(report.generated_at)),
        row("report", status_text(report)),
        row("found in", sources(&report.items)),
    ];
    header
        .into_iter()
        .chain(report.items.iter().flat_map(item_rows))
        .take(MAX_ROWS)
        .collect()
}

#[cfg(test)]
#[path = "device_report_view_tests.rs"]
mod tests;
