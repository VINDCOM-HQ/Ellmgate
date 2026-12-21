use ellmgate_app_core::session_export::{
    ExportsConfirm, ExportsPanel, ShareDialog, ShareStep, preview_lines, receipt_lines,
};
use ellmgate_client::{AccessText, ExportAccess, PurposeText};
use ratatui::layout::Rect;
use ratatui::style::{Style, Stylize};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, Borders, Clear, Paragraph, Wrap};

use crate::theme::Theme;
use crate::ui::{centered_rect, truncate};

const AUDIENCE_ROWS: usize = 8;
const EXPORT_ROWS: usize = 12;

fn modal_block(title: String, theme: &Theme) -> Block<'static> {
    Block::new()
        .borders(Borders::ALL)
        .border_style(theme.border_focused)
        .title(title)
}

fn step_title(step: ShareStep) -> &'static str {
    match step {
        ShareStep::Purpose => "1/4 purpose",
        ShareStep::Audience => "2/4 audience",
        ShareStep::Expiry => "3/4 expiry",
        ShareStep::Preview => "4/4 review",
        ShareStep::Done => "shared",
    }
}

fn step_hint(dialog: &ShareDialog) -> &'static str {
    match dialog.step {
        ShareStep::Purpose => "↑/↓ choose · Enter next · Esc cancel",
        ShareStep::Audience => "type to search · ↑/↓ move · Space select · Enter next · Esc back",
        ShareStep::Expiry => "type days or ↑/↓ adjust · Enter review · Esc back",
        ShareStep::Preview if dialog.submitting => "sharing…",
        ShareStep::Preview if dialog.loading => "preparing the redacted preview… · Esc back",
        ShareStep::Preview if dialog.preview.is_some() => "y/Enter share · n/Esc back",
        ShareStep::Preview => "Enter retry preview · Esc back",
        ShareStep::Done => "c copy id · Enter/Esc close",
    }
}

fn purpose_lines(dialog: &ShareDialog, theme: &Theme) -> Vec<Line<'static>> {
    dialog
        .purposes
        .iter()
        .enumerate()
        .map(|(index, purpose)| {
            let active = index == dialog.purpose_index;
            let marker = if active { "› " } else { "  " };
            let style = if active { theme.accent } else { theme.text };
            Line::from(vec![
                Span::styled(format!("{marker}{:<10}", purpose.label()), style),
                Span::styled(purpose.description().to_string(), theme.dim),
            ])
        })
        .collect()
}

fn audience_lines(dialog: &ShareDialog, theme: &Theme, width: usize) -> Vec<Line<'static>> {
    let mut lines = vec![
        Line::from(vec![
            Span::styled("search  ", theme.dim),
            Span::styled(dialog.query.clone(), theme.text),
            Span::styled("█", theme.accent),
        ]),
        Line::from(vec![
            Span::styled("access  ", theme.dim),
            Span::styled(ExportAccess::View.label().to_string(), theme.accent),
            Span::styled(format!("   selected {}", dialog.selected.len()), theme.dim),
        ]),
        Line::from(""),
    ];
    if dialog.can_include_sub_departments() {
        let label = if dialog.include_sub_departments {
            "On"
        } else {
            "Off"
        };
        lines.push(Line::from(Span::styled(
            format!("Sub-departments: {label} · Tab to change"),
            theme.dim,
        )));
    }
    if dialog.candidates.is_empty() {
        lines.push(Line::from(Span::styled("  no matches", theme.dim)));
    }
    let start = dialog.cursor.saturating_sub(AUDIENCE_ROWS - 1);
    for (index, candidate) in dialog
        .candidates
        .iter()
        .enumerate()
        .skip(start)
        .take(AUDIENCE_ROWS)
    {
        let check = if dialog.is_selected(candidate) {
            "[x]"
        } else {
            "[ ]"
        };
        let active = index == dialog.cursor;
        let style = if active { theme.accent } else { theme.text };
        let text = format!(
            "{} {check} {:<11}{}  {}",
            if active { "›" } else { " " },
            candidate.kind.label(),
            candidate.label,
            candidate.detail
        );
        lines.push(Line::from(Span::styled(truncate(&text, width), style)));
    }
    lines
}

fn expiry_lines(dialog: &ShareDialog, theme: &Theme) -> Vec<Line<'static>> {
    vec![
        Line::from(vec![
            Span::styled("expires in  ", theme.dim),
            Span::styled(dialog.ttl_input.clone(), theme.text),
            Span::styled("█", theme.accent),
            Span::styled(" days", theme.dim),
        ]),
        Line::from(Span::styled(
            format!("Between 1 and {} days.", dialog.max_ttl_days),
            theme.dim,
        )),
    ]
}

fn review_lines(dialog: &ShareDialog, theme: &Theme) -> Vec<Line<'static>> {
    let audience = if dialog.needs_audience() {
        format!(
            "{} recipient(s), {} access{}",
            dialog.selected.len(),
            ExportAccess::View.label(),
            if dialog.include_sub_departments {
                ", including sub-departments"
            } else {
                ""
            }
        )
    } else {
        String::from("your organisation's support team")
    };
    let mut lines = vec![
        Line::from(vec![
            Span::styled("purpose   ", theme.dim),
            Span::styled(dialog.purpose().label().to_string(), theme.text),
        ]),
        Line::from(vec![
            Span::styled("audience  ", theme.dim),
            Span::styled(audience, theme.text),
        ]),
        Line::from(vec![
            Span::styled("expiry    ", theme.dim),
            Span::styled(format!("{} days", dialog.ttl_input), theme.text),
        ]),
        Line::from(""),
    ];
    if let Some(preview) = &dialog.preview {
        lines.extend(
            preview_lines(preview)
                .into_iter()
                .map(|line| Line::from(Span::styled(line, theme.text))),
        );
    }
    lines
}

pub(crate) fn draw_share(
    frame: &mut ratatui::Frame,
    area: Rect,
    dialog: &ShareDialog,
    theme: &Theme,
) {
    let modal = centered_rect(area, 76, 20);
    frame.render_widget(Clear, modal);
    let title = truncate(&dialog.session_title, 30);
    let block = modal_block(
        format!(" share session · {} · {title} ", step_title(dialog.step)),
        theme,
    );
    let inner = block.inner(modal);
    frame.render_widget(block, modal);
    let width = inner.width as usize;
    let mut lines = match dialog.step {
        ShareStep::Purpose => purpose_lines(dialog, theme),
        ShareStep::Audience => audience_lines(dialog, theme, width),
        ShareStep::Expiry => expiry_lines(dialog, theme),
        ShareStep::Preview => review_lines(dialog, theme),
        ShareStep::Done => dialog
            .receipt
            .as_ref()
            .map(|receipt| {
                receipt_lines(receipt)
                    .into_iter()
                    .map(|line| Line::from(Span::styled(line, theme.text)))
                    .collect()
            })
            .unwrap_or_default(),
    };
    if let Some(error) = &dialog.error {
        lines.push(Line::from(""));
        lines.push(Line::from(Span::styled(error.clone(), theme.tool_err)));
    }
    lines.push(Line::from(""));
    lines.push(Line::from(Span::styled(step_hint(dialog), theme.dim)));
    frame.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), inner);
}

fn tab_spans(panel: &ExportsPanel, theme: &Theme) -> Vec<Span<'static>> {
    [
        ellmgate_client::ExportScope::Mine,
        ellmgate_client::ExportScope::Shared,
    ]
    .into_iter()
    .flat_map(|scope| {
        let style = if scope == panel.scope {
            Style::new().reversed().bold()
        } else {
            theme.dim
        };
        [
            Span::styled(format!(" {} ", scope.label()), style),
            Span::raw("  "),
        ]
    })
    .collect()
}

fn export_row(columns: &[String; 5], width: usize) -> String {
    let fixed = 16 + 10 + 9 + 11;
    let title_width = width.saturating_sub(fixed + 4).max(8);
    format!(
        "{:<tw$} {:<16} {:<10} {:<9} {}",
        truncate(&columns[0], title_width),
        truncate(&columns[1], 16),
        truncate(&columns[2], 10),
        columns[3],
        columns[4],
        tw = title_width
    )
}

fn confirm_line(confirm: &ExportsConfirm, theme: &Theme) -> Line<'static> {
    let text = match confirm {
        ExportsConfirm::Revoke { title, .. } => {
            format!("Revoke \"{title}\" for everyone? This cannot be undone. y confirm · n cancel")
        }
    };
    Line::from(Span::styled(text, theme.tool_err.bold()))
}

pub(crate) fn draw_exports(
    frame: &mut ratatui::Frame,
    area: Rect,
    panel: &ExportsPanel,
    theme: &Theme,
) {
    let modal = centered_rect(area, 90, 22);
    frame.render_widget(Clear, modal);
    let block = modal_block(String::from(" shared sessions "), theme);
    let inner = block.inner(modal);
    frame.render_widget(block, modal);
    let width = inner.width as usize;
    let header: [String; 5] = [
        String::from("title"),
        String::from("owner"),
        String::from("purpose"),
        String::from("status"),
        String::from("expires"),
    ];
    let mut lines = vec![
        Line::from(tab_spans(panel, theme)),
        Line::from(""),
        Line::from(Span::styled(export_row(&header, width), theme.dim)),
    ];
    if panel.loading {
        lines.push(Line::from(Span::styled("  loading…", theme.dim)));
    } else if panel.items.is_empty() && panel.error.is_none() {
        lines.push(Line::from(Span::styled("  nothing shared yet", theme.dim)));
    }
    let start = panel.cursor.saturating_sub(EXPORT_ROWS - 1);
    for (index, item) in panel.items.iter().enumerate().skip(start).take(EXPORT_ROWS) {
        let active = index == panel.cursor;
        let style = if active {
            theme.accent.reversed()
        } else {
            theme.text
        };
        let row = export_row(&ExportsPanel::row_columns(item), width);
        lines.push(Line::from(Span::styled(row, style)));
    }
    lines.push(Line::from(""));
    if let Some(error) = &panel.error {
        lines.push(Line::from(Span::styled(error.clone(), theme.tool_err)));
    }
    match &panel.confirm {
        Some(confirm) => lines.push(confirm_line(confirm, theme)),
        None => {
            let mut actions = vec!["Tab switch", "↑/↓ move", "g refresh"];
            if panel.selected().is_some_and(|item| panel.can_revoke(item)) {
                actions.push("r revoke");
            }
            actions.push("Esc close");
            lines.push(Line::from(Span::styled(actions.join(" · "), theme.dim)));
        }
    }
    frame.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), inner);
}
