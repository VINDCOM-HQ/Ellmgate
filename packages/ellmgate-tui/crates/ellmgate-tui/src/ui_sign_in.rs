use ellmgate_tui_core::enterprise::DeviceCodePrompt;
use ratatui::style::Stylize;
use ratatui::text::{Line, Span};

use crate::theme::Theme;

pub(crate) const PHISHING_WARNING: &str =
    "Never enter a code that someone else sent you. Only use a code you started here.";

fn countdown(prompt: &DeviceCodePrompt, now_ms: u64, theme: &Theme) -> Line<'static> {
    let remaining = prompt.remaining_secs(now_ms);
    if remaining == 0 {
        return Line::from(Span::styled(
            "  This code has expired. Press r for a new code.",
            theme.tool_err,
        ));
    }
    Line::from(Span::styled(
        format!("  Code expires in {}:{:02}", remaining / 60, remaining % 60),
        theme.dim,
    ))
}

fn copy_hint(prompt: &DeviceCodePrompt) -> &'static str {
    if prompt.verification_uri_complete.is_some() {
        "  c copy link \u{b7} Esc cancel \u{b7} Ctrl-C quit"
    } else {
        "  c copy address \u{b7} Esc cancel \u{b7} Ctrl-C quit"
    }
}

pub(crate) fn device_code_lines(
    prompt: &DeviceCodePrompt,
    now_ms: u64,
    theme: &Theme,
) -> Vec<Line<'static>> {
    vec![
        Line::from(Span::styled(format!("  {}", prompt.reason), theme.dim)),
        Line::from(""),
        Line::from(Span::styled(
            "  On a phone or another computer, go to:",
            theme.text,
        )),
        Line::from(Span::styled(
            format!("    {}", prompt.verification_uri),
            theme.accent,
        )),
        Line::from(""),
        Line::from(Span::styled("  and enter this code:", theme.text)),
        Line::from(Span::styled(
            format!("    {}", prompt.user_code),
            theme.accent.bold(),
        )),
        Line::from(""),
        Line::from(vec![
            Span::styled("  Only enter it at ", theme.conn_warn),
            Span::styled(prompt.idp_host.clone(), theme.conn_warn.bold()),
            Span::styled(", your organisation's sign-in page.", theme.conn_warn),
        ]),
        Line::from(Span::styled(
            format!("  {PHISHING_WARNING}"),
            theme.conn_warn,
        )),
        Line::from(""),
        countdown(prompt, now_ms, theme),
        Line::from(""),
        Line::from(Span::styled(copy_hint(prompt), theme.dim)),
    ]
}

#[cfg(test)]
#[path = "ui_sign_in_tests.rs"]
mod tests;
