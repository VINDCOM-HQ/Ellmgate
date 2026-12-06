use ratatui::layout::Rect;
use ratatui::style::{Style, Stylize};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, Borders, Clear, Paragraph, Wrap};

use crate::state::{AvailabilityTone, ModelAvailabilityView, SessionExpiryView};
use crate::theme::Theme;

const PANEL_WIDTH_PERCENT: u16 = 72;
const PANEL_BASE_HEIGHT: u16 = 14;

fn tone_style(tone: AvailabilityTone, theme: &Theme) -> Style {
    match tone {
        AvailabilityTone::Blocked => theme.conn_err,
        AvailabilityTone::Warning => theme.conn_warn,
    }
}

fn status_pill(label: &str, style: Style) -> Span<'static> {
    Span::styled(format!("\u{25cf} {label}"), style.bold())
}

pub(crate) fn draw_model_availability(
    frame: &mut ratatui::Frame,
    area: Rect,
    view: &ModelAvailabilityView,
    theme: &Theme,
) {
    let suggestion_rows = if view.suggestions.is_empty() {
        0
    } else {
        view.suggestions.len() as u16 + 2
    };
    let modal = crate::ui::centered_rect(
        area,
        PANEL_WIDTH_PERCENT,
        PANEL_BASE_HEIGHT + suggestion_rows,
    );
    frame.render_widget(Clear, modal);
    let block = Block::new()
        .borders(Borders::ALL)
        .border_style(tone_style(view.tone, theme))
        .style(Style::new().bg(theme.surface))
        .title(view.title);
    let inner = block.inner(modal);
    frame.render_widget(block, modal);

    let mut lines: Vec<Line> = vec![
        Line::from(Span::styled("\u{25c7}  ELLMGATE", theme.accent.bold())),
        Line::from(""),
        Line::from(status_pill(view.status, tone_style(view.tone, theme))),
        Line::from(""),
        Line::from(Span::styled(view.explanation.clone(), theme.text)),
        Line::from(""),
        Line::from(Span::styled(view.next_step, theme.dim)),
    ];
    if !view.suggestions.is_empty() {
        lines.push(Line::from(""));
        lines.push(Line::from(Span::styled(
            "Available instead",
            theme.accent.bold(),
        )));
        lines.extend(view.suggestions.iter().enumerate().map(|(index, model)| {
            Line::from(vec![
                Span::styled(format!("{}  ", index + 1), theme.accent),
                Span::styled(model.clone(), theme.text),
            ])
        }));
    }
    lines.push(Line::from(""));
    lines.push(Line::from(Span::styled(view.hint, theme.dim)));
    frame.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), inner);
}

pub(crate) fn expiry_lines(view: &SessionExpiryView, theme: &Theme) -> Vec<Line<'static>> {
    vec![
        Line::from(vec![
            Span::styled(format!("  {}  ", view.title), theme.accent.bold()),
            status_pill(view.reason_label, theme.conn_warn),
        ]),
        Line::from(""),
        Line::from(Span::styled(format!("  {}", view.explanation), theme.text)),
        Line::from(Span::styled(format!("  {}", view.kept), theme.dim)),
        Line::from(""),
    ]
}

#[cfg(test)]
#[path = "ui_availability_tests.rs"]
mod tests;
