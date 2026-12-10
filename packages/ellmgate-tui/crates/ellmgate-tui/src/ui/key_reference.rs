use ellmgate_app_core::commands::{self, GROUPS};

use super::*;

const KEY_COLUMN: usize = 22;

fn key_line(keys: &str, action: &str, theme: &Theme) -> Line<'static> {
    Line::from(vec![
        Span::styled(format!("  {keys:<KEY_COLUMN$}"), theme.role_assistant),
        Span::styled(action.to_string(), theme.dim),
    ])
}

pub(crate) fn group_lines(theme: &Theme) -> Vec<Line<'static>> {
    GROUPS
        .iter()
        .map(|group| {
            let names: Vec<String> = commands::in_group(*group)
                .map(|spec| format!("/{}", spec.slash))
                .collect();
            Line::from(vec![
                Span::styled(format!("  {:<KEY_COLUMN$}", group.title()), theme.accent),
                Span::styled(names.join(" "), theme.dim),
            ])
        })
        .collect()
}

fn modal(frame: &mut ratatui::Frame, area: Rect, title: &str, theme: &Theme) -> Rect {
    let height = area.height.saturating_sub(2).max(1);
    let modal = centered_rect(area, 80, height);
    frame.render_widget(Clear, modal);
    let block = Block::new()
        .borders(Borders::ALL)
        .border_style(theme.border_focused)
        .title(format!(" {title} "));
    let inner = block.inner(modal);
    frame.render_widget(block, modal);
    inner
}

pub(super) fn draw_keys(frame: &mut ratatui::Frame, area: Rect, theme: &Theme) {
    let inner = modal(frame, area, "keys", theme);
    let mut lines: Vec<Line> = vec![Line::from(Span::styled("KEYS", theme.accent))];
    lines.extend(
        commands::key_reference()
            .iter()
            .map(|(keys, action)| key_line(keys, action, theme)),
    );
    lines.push(Line::from(""));
    lines.push(Line::from(Span::styled(
        "COMMANDS · type / to filter · Ctrl+P to search",
        theme.accent,
    )));
    lines.extend(group_lines(theme));
    lines.push(Line::from(""));
    lines.push(Line::from(Span::styled("Esc to close", theme.dim)));
    frame.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), inner);
}

const HELP_ROWS: &[(&str, &str)] = &[
    ("Enter", "send the prompt, open a session, choose an item"),
    ("Esc", "interrupt the turn, close a dialog, back out"),
    ("Tab", "accept a completion; switch pane outside the prompt"),
    ("i", "focus the prompt from the session list or transcript"),
    ("j / k", "move the selection or scroll"),
    ("y / n", "permission: allow once / reject"),
    (
        "a",
        "permission: allow this exact command for this session, when offered",
    ),
    ("r / c", "organisation policy: retry / continue without it"),
    ("Ctrl+O", "background processes: list and stop them"),
    ("Space", "toggle a multi-select question option"),
    (
        "Mouse drag",
        "select transcript text; right-click or Ctrl+C copies",
    ),
    ("Ctrl+P", "search every command"),
    ("/keys", "the full keyboard reference"),
];

pub(super) fn draw_help(frame: &mut ratatui::Frame, area: Rect, theme: &Theme) {
    let inner = modal(frame, area, "help", theme);
    let mut lines: Vec<Line> = HELP_ROWS
        .iter()
        .map(|(keys, action)| key_line(keys, action, theme))
        .collect();
    lines.push(Line::from(""));
    lines.push(Line::from(Span::styled("COMMANDS", theme.accent)));
    lines.extend(group_lines(theme));
    lines.push(Line::from(""));
    lines.push(Line::from(Span::styled("Esc to close", theme.dim)));
    frame.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), inner);
}
