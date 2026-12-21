use ellmgate_app_core::dialog::LessonPrompt;
use ellmgate_app_core::harness::cost::usd;
use ellmgate_app_core::harness::improvement::{heading, probes_line};
use ellmgate_app_core::harness::sub_agents::SubAgentRow;
use ellmgate_app_core::render::wrap_words;
use ellmgate_client::api::sub_agent::SubAgentStatus;

use super::*;
use crate::state::WaitingCard;

const DOCK_MIN_PANE: u16 = 14;
const SIDEBAR_AGENT_ROWS: usize = 6;
const SIDEBAR_PERSONA_ROWS: usize = 4;
pub(crate) const LATER_HINT: &str = "Tab later";

fn card_lines(card: &WaitingCard<'_>, width: usize, theme: &Theme) -> Vec<Line<'static>> {
    let labels = card.labels();
    let label = (!labels.is_empty()).then(|| {
        Line::from(Span::styled(
            truncate(&labels.join(" · "), width),
            theme.dim,
        ))
    });
    let summary = Line::from(Span::styled(truncate(&card.summary(), width), theme.text));
    label.into_iter().chain([summary]).collect()
}

fn improvement_lines(app: &AppState, width: usize, theme: &Theme) -> Vec<Line<'static>> {
    let Some(progress) = app.improvement_view() else {
        return Vec::new();
    };
    let attempts = Line::from(Span::styled(
        truncate(&probes_line(progress), width),
        theme.text,
    ));
    let lesson = app.pending_lesson().map(|lesson| {
        Line::from(vec![
            Span::styled("lesson ", theme.accent),
            Span::styled(
                truncate(
                    &ellmgate_app_core::harness::improvement::lesson_note(lesson),
                    width.saturating_sub(7),
                ),
                theme.text,
            ),
        ])
    });
    std::iter::once(attempts).chain(lesson).collect()
}

fn dock_cards(app: &AppState, width: u16) -> (usize, usize) {
    let inner = usize::from(width.saturating_sub(2));
    let waiting = app
        .waiting_card()
        .filter(|card| !matches!(card, WaitingCard::Lesson(_)))
        .map_or(0, |card| card.labels().len().min(1) + 1);
    let improving = app
        .improvement_view()
        .map_or(0, |_| improvement_lines(app, inner, &app.theme).len());
    (waiting, improving)
}

pub(crate) fn dock_height(app: &AppState, pane: Rect) -> u16 {
    if pane.height < DOCK_MIN_PANE {
        return 0;
    }
    let (waiting, improving) = dock_cards(app, pane.width);
    let card = |lines: usize| if lines == 0 { 0 } else { lines + 2 };
    u16::try_from(card(waiting) + card(improving)).unwrap_or(0)
}

fn draw_card(
    frame: &mut ratatui::Frame,
    area: Rect,
    title: String,
    border: Style,
    lines: Vec<Line<'static>>,
) {
    let block = Block::new()
        .borders(Borders::ALL)
        .border_style(border)
        .title(title);
    let inner = block.inner(area);
    frame.render_widget(block, area);
    frame.render_widget(Paragraph::new(lines), inner);
}

pub(crate) fn draw_dock(frame: &mut ratatui::Frame, area: Rect, app: &AppState, theme: &Theme) {
    if area.height == 0 {
        return;
    }
    let inner = usize::from(area.width.saturating_sub(2));
    let (waiting, improving) = dock_cards(app, area.width);
    let card = |lines: usize| if lines == 0 { 0 } else { lines as u16 + 2 };
    let rows =
        Layout::vertical([Constraint::Length(card(waiting)), Constraint::Min(0)]).split(area);
    if waiting > 0
        && let Some(found) = app.waiting_card()
    {
        let count = app.waiting_count();
        let more = if count > 1 {
            format!(" · {count} waiting")
        } else {
            String::new()
        };
        draw_card(
            frame,
            rows[0],
            format!(" waiting on you{more} · {} ", found.action()),
            theme.conn_warn,
            card_lines(&found, inner, theme),
        );
    }
    if improving > 0
        && let Some(progress) = app.improvement_view()
    {
        let hint = if app.pending_lesson().is_some() {
            " · Ctrl+L keep or discard"
        } else {
            ""
        };
        draw_card(
            frame,
            rows[1],
            format!(" {}{hint} ", heading(progress)),
            theme.border_focused,
            improvement_lines(app, inner, theme),
        );
    }
}

pub(crate) fn label_lines(labels: &[String], width: usize, theme: &Theme) -> Vec<Line<'static>> {
    labels
        .iter()
        .flat_map(|label| wrap_words(label, width.max(1)))
        .map(|row| Line::from(Span::styled(row, theme.dim)))
        .collect()
}

pub(crate) fn draw_lesson(
    frame: &mut ratatui::Frame,
    area: Rect,
    prompt: &LessonPrompt,
    theme: &Theme,
) {
    let width = usize::from((area.width * 64 / 100).saturating_sub(2)).max(1);
    let origin = (!prompt.origin.is_empty())
        .then(|| Line::from(Span::styled(prompt.origin.clone(), theme.dim)));
    let lines: Vec<Line<'static>> = origin
        .into_iter()
        .chain(
            wrap_words(&prompt.note, width)
                .into_iter()
                .map(|row| Line::from(Span::styled(row, theme.text))),
        )
        .chain([
            Line::from(""),
            permission_option_line(true, "k", "keep it for later turns", theme),
            permission_option_line(false, "d", "discard it", theme),
            Line::from(Span::styled(
                "Enter or k keep \u{b7} d discard \u{b7} Esc decide later",
                theme.dim,
            )),
        ])
        .collect();
    let modal = centered_rect(area, 64, (lines.len() as u16).saturating_add(2));
    frame.render_widget(Clear, modal);
    let block = Block::new()
        .style(Style::default().bg(theme.surface))
        .borders(Borders::ALL)
        .border_style(theme.border_focused)
        .title(" lesson from the improvement loop ");
    let inner = block.inner(modal);
    frame.render_widget(block, modal);
    frame.render_widget(
        Paragraph::new(lines).style(Style::default().bg(theme.surface)),
        inner,
    );
}

fn status_style(status: SubAgentStatus, theme: &Theme) -> Style {
    match status {
        SubAgentStatus::Running => theme.tool,
        SubAgentStatus::Waiting => theme.conn_warn,
        SubAgentStatus::Finished => theme.tool_ok,
        SubAgentStatus::Failed => theme.tool_err,
        SubAgentStatus::Queued | SubAgentStatus::Stopped => theme.dim,
    }
}

fn agent_row(row: &SubAgentRow, width: usize, theme: &Theme) -> Line<'static> {
    let cost = row.cost.map(usd).unwrap_or_default();
    let label = truncate(&row.label(), width.saturating_sub(cost.len() + 3));
    let gap = width.saturating_sub(label.chars().count() + cost.chars().count() + 2);
    Line::from(vec![
        Span::styled(format!("  {label}"), status_style(row.status, theme)),
        Span::raw(" ".repeat(gap)),
        Span::styled(cost, theme.dim),
    ])
}

pub(crate) fn sub_agent_lines(app: &AppState, width: usize, theme: &Theme) -> Vec<Line<'static>> {
    let rows = app.sub_agent_rows();
    if rows.is_empty() {
        return Vec::new();
    }
    let waiting = app.sub_agents_waiting();
    let heading = if waiting > 0 {
        format!("AGENTS  {} · {waiting} waiting", rows.len())
    } else {
        format!("AGENTS  {}", rows.len())
    };
    let more = rows.len().saturating_sub(SIDEBAR_AGENT_ROWS);
    std::iter::once(Line::from(""))
        .chain([Line::from(Span::styled(heading, theme.accent))])
        .chain(
            rows.iter()
                .take(SIDEBAR_AGENT_ROWS)
                .map(|row| agent_row(row, width, theme)),
        )
        .chain((more > 0).then(|| Line::styled(format!("  +{more} more · Ctrl+T"), theme.dim)))
        .collect()
}

pub(crate) fn cost_lines(app: &AppState, theme: &Theme) -> Option<Vec<Line<'static>>> {
    let summary = app.session_cost()?;
    let own = Line::from(Span::styled(
        format!("COST  {} own", usd(summary.own)),
        theme.dim,
    ));
    let total = summary.has_sub_agents().then(|| {
        Line::from(Span::styled(
            format!("      {} total", usd(summary.total)),
            theme.dim,
        ))
    });
    let personas = summary
        .persona_rows()
        .take(SIDEBAR_PERSONA_ROWS)
        .map(|(name, cost)| {
            Line::from(Span::styled(
                format!("  {:<14}{}", truncate(name, 14), usd(*cost)),
                theme.dim,
            ))
        })
        .collect::<Vec<_>>();
    let personas = if summary.has_sub_agents() {
        personas
    } else {
        Vec::new()
    };
    Some(std::iter::once(own).chain(total).chain(personas).collect())
}
