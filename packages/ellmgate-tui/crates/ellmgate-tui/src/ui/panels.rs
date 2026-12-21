use super::*;

pub(super) fn mcp_tone_style(tone: McpTone, theme: &Theme) -> Style {
    match tone {
        McpTone::Ok => theme.conn_ok,
        McpTone::Warn => theme.conn_warn,
        McpTone::Error => theme.tool_err,
        McpTone::Muted => theme.dim,
    }
}

pub(super) fn severity_column(severity: McpSeverity, theme: &Theme) -> Span<'static> {
    Span::styled(
        format!("{:<12}", severity.label()),
        mcp_tone_style(severity.tone(), theme),
    )
}

pub(super) fn clamp_spans(spans: Vec<Span<'static>>, width: usize) -> Vec<Span<'static>> {
    let mut used = 0usize;
    let mut kept: Vec<Span<'static>> = Vec::with_capacity(spans.len());
    for span in spans {
        if used >= width {
            break;
        }
        let length = span.content.chars().count();
        if used + length <= width {
            used += length;
            kept.push(span);
            continue;
        }
        let room = width - used;
        let text: String = span.content.chars().take(room).collect();
        used = width;
        kept.push(Span::styled(text, span.style));
    }
    kept
}

pub(super) fn measured_line(
    left: Vec<Span<'static>>,
    measure: &str,
    width: usize,
    theme: &Theme,
) -> Line<'static> {
    let mut spans = clamp_spans(left, width);
    let used: usize = spans.iter().map(|span| span.content.chars().count()).sum();
    let budget = width.saturating_sub(used + 1);
    if measure.is_empty() || budget == 0 {
        return Line::from(spans);
    }
    let measure = truncate(measure, budget);
    let pad = width.saturating_sub(used + measure.chars().count());
    spans.push(Span::raw(" ".repeat(pad)));
    spans.push(Span::styled(measure, theme.dim));
    Line::from(spans)
}

pub(super) fn indented_line(text: &str, width: usize, style: Style) -> Line<'static> {
    Line::from(clamp_spans(
        vec![Span::styled(
            format!("      {}", truncate(text, width.saturating_sub(6).max(1))),
            style,
        )],
        width,
    ))
}

pub(super) fn mcp_row_line(row: &McpRow, width: usize, theme: &Theme) -> Line<'static> {
    match row {
        McpRow::Blank => Line::from(""),
        McpRow::Banner { text, tone } => Line::from(clamp_spans(
            vec![Span::styled(
                truncate(text, width.max(1)),
                mcp_tone_style(*tone, theme),
            )],
            width,
        )),
        McpRow::Note(text) => indented_line(text, width, theme.dim),
        McpRow::Hint(text) => indented_line(text, width, theme.conn_warn),
        McpRow::Server {
            name,
            state,
            measure,
            detail,
            expanded,
            selected,
        } => {
            let caret = if *expanded { "\u{25be}" } else { "\u{25b8}" };
            let cursor = if *selected { "\u{258e}" } else { " " };
            let mut left = vec![
                Span::styled(
                    format!("{cursor}{caret} "),
                    if *selected { theme.accent } else { theme.dim },
                ),
                Span::styled(
                    format!("{} ", state.glyph()),
                    mcp_tone_style(state.tone(), theme),
                ),
                Span::styled(format!("{name:<18}"), theme.text),
                Span::styled(
                    format!("{:<20}", state.label()),
                    mcp_tone_style(state.tone(), theme),
                ),
            ];
            if let Some(detail) = detail {
                let used: usize = left.iter().map(|span| span.content.chars().count()).sum();
                let budget = width
                    .saturating_sub(used + measure.chars().count() + 2)
                    .min(40);
                if budget > 3 {
                    left.push(Span::styled(
                        format!("{} ", truncate(detail, budget)),
                        theme.dim,
                    ));
                }
            }
            measured_line(left, measure, width, theme)
        }
        McpRow::Tool {
            name,
            severity,
            gate,
        } => {
            let left = vec![
                Span::styled(String::from("      \u{2502} "), theme.dim),
                severity_column(*severity, theme),
                Span::styled(truncate(name, width.saturating_sub(24).max(1)), theme.text),
            ];
            let measure = match gate {
                McpGate::Human => McpGate::Human.label(),
                McpGate::NotRequired => "",
            };
            measured_line(left, measure, width, theme)
        }
    }
}

pub(super) fn draw_mcp(frame: &mut ratatui::Frame, area: Rect, panel: &McpPanel, theme: &Theme) {
    let height = (area.height * 8 / 10).clamp(4u16.min(area.height), area.height);
    let modal = centered_rect(area, 86, height);
    frame.render_widget(Clear, modal);

    let inventory = panel.inventory();
    let mut title = String::from(" mcp ");
    if !inventory.governance_mode.is_empty() {
        title = format!(" mcp \u{b7} {} ", inventory.governance_mode);
    }
    let block = Block::new()
        .borders(Borders::ALL)
        .border_style(theme.border_focused)
        .title(title)
        .style(Style::new().bg(theme.surface));
    let inner = block.inner(modal);
    frame.render_widget(block, modal);
    if inner.width == 0 || inner.height == 0 {
        return;
    }

    let rows = Layout::vertical([Constraint::Min(0), Constraint::Length(1)]).split(inner);
    let width = rows[0].width as usize;
    let mut lines: Vec<Line> = panel
        .rows()
        .iter()
        .map(|row| mcp_row_line(row, width, theme))
        .collect();
    if lines.is_empty() {
        lines.push(Line::from(Span::styled(
            "no mcp servers are published to you",
            theme.dim,
        )));
    }
    let scroll = panel.scroll(rows[0].height as usize) as u16;
    frame.render_widget(Paragraph::new(lines).scroll((scroll, 0)), rows[0]);
    frame.render_widget(
        Paragraph::new(Line::from(Span::styled(
            truncate(
                "enter sign in \u{b7} t tools \u{b7} a authorise \u{b7} r refresh \u{b7} esc close",
                width,
            ),
            theme.dim,
        ))),
        rows[1],
    );
}

pub(super) fn draw_info(
    frame: &mut ratatui::Frame,
    area: Rect,
    title: &str,
    lines: &[String],
    theme: &Theme,
) {
    let height = (lines.len() as u16 + 4).clamp(4, area.height);
    let modal = centered_rect(area, 72, height);
    frame.render_widget(Clear, modal);
    let block = Block::new()
        .borders(Borders::ALL)
        .border_style(theme.border_focused)
        .title(format!(" {title} "));
    let inner = block.inner(modal);
    frame.render_widget(block, modal);

    let mut rows: Vec<Line> = lines
        .iter()
        .map(|line| {
            Line::from(Span::styled(
                truncate(line, inner.width as usize),
                theme.text,
            ))
        })
        .collect();
    rows.push(Line::from(""));
    rows.push(Line::from(Span::styled("Esc to close", theme.dim)));
    frame.render_widget(Paragraph::new(rows), inner);
}

fn question_lines(text: &str, width: usize, style: Style) -> Vec<Line<'static>> {
    ellmgate_app_core::render::wrap_words(text, width)
        .into_iter()
        .map(|row| Line::from(Span::styled(row, style)))
        .collect()
}

fn question_options(
    state: &QuestionState,
    question: &ellmgate_client::api::approval::QuestionItem,
    width: usize,
    height: usize,
    theme: &Theme,
) -> Vec<Line<'static>> {
    use ellmgate_app_core::untrusted_text::plain_text;

    let mut rows = Vec::new();
    let mut selected_start = 0;
    let mut selected_end = 0;
    for (index, option) in question.choices.iter().enumerate() {
        let selected = index == state.selected;
        if selected {
            selected_start = rows.len();
        }
        let cursor = if selected { "▸" } else { " " };
        let mark = if state.is_multiple() {
            if state.is_toggled(index) {
                "[x] "
            } else {
                "[ ] "
            }
        } else {
            ""
        };
        let label = plain_text(&option.label, 300).unwrap_or_default();
        let style = if selected {
            theme.role_assistant
        } else {
            theme.text
        };
        rows.extend(question_lines(
            &format!("{cursor} {}. {mark}{label}", index + 1),
            width,
            style,
        ));
        if let Some(description) = plain_text(&option.description, 400) {
            rows.extend(question_lines(&description, width, theme.dim));
        }
        if selected {
            selected_end = rows.len();
        }
    }
    if state.has_custom() {
        let selected = state.is_custom_row();
        if selected {
            selected_start = rows.len();
        }
        let cursor = if selected { "▸" } else { " " };
        rows.extend(question_lines(
            &format!("{cursor} Write my own answer"),
            width,
            if selected {
                theme.role_assistant
            } else {
                theme.dim
            },
        ));
        if selected {
            selected_end = rows.len();
        }
    }

    let offset = selected_end
        .saturating_sub(height)
        .min(selected_start)
        .min(rows.len().saturating_sub(height));
    rows.into_iter().skip(offset).take(height).collect()
}

fn asked_by_rows(
    labels: &[String],
    width: usize,
    available: usize,
    theme: &Theme,
) -> Vec<Line<'static>> {
    super::harness::label_lines(labels, width, theme)
        .into_iter()
        .take(available.saturating_sub(1))
        .collect()
}

pub(super) fn draw_question_modal(
    frame: &mut ratatui::Frame,
    area: Rect,
    state: &QuestionState,
    later: bool,
    theme: &Theme,
) {
    use ellmgate_app_core::question::QuestionDelivery;
    use ellmgate_app_core::untrusted_text::plain_text;

    let Some(question) = state.active() else {
        return;
    };
    if area.width < 3 || area.height < 3 {
        return;
    }

    let width_percent = if area.width < 72 { 100 } else { 72 };
    let width = usize::from((area.width * width_percent / 100).saturating_sub(2));
    let height = usize::from(area.height.saturating_sub(2));
    let (current, total) = state.question_index();
    let heading = plain_text(&question.heading, 30).unwrap_or_else(|| "Question".into());
    let mut title = if total > 1 {
        format!(" {}/{total} · {heading} ", current + 1)
    } else {
        format!(" {heading} ")
    };

    let enter = if current + 1 < total {
        "Enter next"
    } else {
        "Enter send"
    };
    let footer = match (
        state.delivery,
        state.completed(),
        state.custom_mode,
        state.is_multiple(),
    ) {
        (QuestionDelivery::Sending, _, _, _) => "Sending…".into(),
        (_, true, _, _) => "Enter retry · ← edit · Esc dismiss".into(),
        (_, false, true, _) => format!("{enter} · Esc back"),
        (_, false, false, true) => {
            format!("↑↓ move · Space select · {enter} · ← back · Esc dismiss")
        }
        _ => format!("↑↓ move · {enter} · ← back · Esc dismiss"),
    };
    let footer = if later {
        format!("{footer} · {}", super::harness::LATER_HINT)
    } else {
        footer
    };
    let mut footer_rows = question_lines(&footer, width, theme.dim);
    footer_rows.truncate(height);
    let available = height - footer_rows.len();
    let feedback = (state.delivery == QuestionDelivery::Failed)
        .then(|| question_lines("Could not send. Try again.", width, theme.conn_warn));
    let feedback_limit = available.saturating_sub(usize::from(!state.completed()));
    let feedback_rows = feedback
        .unwrap_or_default()
        .into_iter()
        .take(feedback_limit)
        .collect::<Vec<_>>();
    let available = available - feedback_rows.len();

    let asked_rows = asked_by_rows(&state.labels, width, available, theme);
    let asked_count = asked_rows.len();
    let available = available - asked_count;
    let prompt_rows = plain_text(&question.text, 2500)
        .map(|text| question_lines(&text, width, theme.accent))
        .unwrap_or_default();
    let prompt_limit = if state.completed() {
        available
    } else {
        available.saturating_sub(2).min((available / 2).max(1))
    };
    let offset = if prompt_rows.len() > prompt_limit && prompt_limit > 0 {
        let page_count = prompt_rows.len().div_ceil(prompt_limit);
        let page = state.prompt_page.min(page_count - 1);
        title = format!(" PgUp/Dn {}/{page_count} ·{} ", page + 1, title.trim_end());
        page * prompt_limit
    } else {
        0
    };
    let mut lines: Vec<_> = asked_rows
        .into_iter()
        .chain(prompt_rows.into_iter().skip(offset).take(prompt_limit))
        .collect();
    let available = available - (lines.len() - asked_count);
    if !state.completed() {
        if state.custom_mode {
            let input = plain_text(&state.custom_input, 4000).unwrap_or_default();
            let input = if input.is_empty() {
                "Write my own answer"
            } else {
                input.as_str()
            };
            let rows = question_lines(&format!("❯ {input}"), width, theme.text);
            let offset = rows.len().saturating_sub(available);
            lines.extend(rows.into_iter().skip(offset));
        } else {
            lines.extend(question_options(state, question, width, available, theme));
        }
    }
    lines.extend(feedback_rows);
    lines.extend(footer_rows);

    let modal = centered_rect(area, width_percent, (lines.len() as u16).saturating_add(2));
    frame.render_widget(Clear, modal);
    let block = Block::new()
        .borders(Borders::ALL)
        .border_style(theme.border_focused)
        .title(title);
    let inner = block.inner(modal);
    frame.render_widget(block, modal);
    frame.render_widget(Paragraph::new(lines), inner);
}
pub(super) fn draw_fatal(frame: &mut ratatui::Frame, area: Rect, message: &str, theme: &Theme) {
    frame.render_widget(Clear, area);
    let modal = centered_rect(area, 74, fatal_height(message));
    frame.render_widget(Clear, modal);
    let block = Block::default()
        .borders(Borders::ALL)
        .border_style(theme.tool_err)
        .title(" Ellmgate — centrally managed ");
    let inner = block.inner(modal);
    frame.render_widget(block, modal);
    let message_lines = message
        .lines()
        .map(|line| Line::from(Span::styled(line.to_string(), theme.text)));
    let lines: Vec<Line> = [
        Line::from(Span::styled("Cannot start", theme.tool_err)),
        Line::from(""),
    ]
    .into_iter()
    .chain(message_lines)
    .chain([
        Line::from(""),
        Line::from(Span::styled(
            "This build is centrally managed by the admin console and will not run unmanaged.",
            theme.text,
        )),
        Line::from(""),
        Line::from(Span::styled("Press q or Ctrl+C to quit.", theme.accent)),
    ])
    .collect();
    frame.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), inner);
}

const FATAL_MIN_HEIGHT: u16 = 13;
const FATAL_FRAME_LINES: usize = 10;
const FATAL_WRAP_WIDTH: usize = 60;

pub(crate) fn fatal_height(message: &str) -> u16 {
    let wrapped: usize = message
        .lines()
        .map(|line| line.chars().count().div_ceil(FATAL_WRAP_WIDTH).max(1))
        .sum();
    u16::try_from(wrapped + FATAL_FRAME_LINES)
        .unwrap_or(u16::MAX)
        .max(FATAL_MIN_HEIGHT)
}

pub(crate) fn centered_rect(area: Rect, width_percent: u16, height: u16) -> Rect {
    if area.width == 0 || area.height == 0 {
        return Rect {
            x: area.x,
            y: area.y,
            width: 0,
            height: 0,
        };
    }
    let width = (area.width * width_percent / 100).clamp(1, area.width);
    let height = height.clamp(1, area.height);
    Rect {
        x: area.x + (area.width - width) / 2,
        y: area.y + (area.height - height) / 2,
        width,
        height,
    }
}

pub(super) fn anchored_above(container: Rect, width_percent: u16, height: u16) -> Rect {
    if container.width == 0 {
        return Rect {
            x: container.x,
            y: container.y,
            width: 0,
            height: 0,
        };
    }
    let width = (container.width * width_percent / 100).clamp(1, container.width);
    let height = height.min(container.y.max(1));
    Rect {
        x: container.x + (container.width - width) / 2,
        y: container.y.saturating_sub(height),
        width,
        height,
    }
}

pub(super) fn permission_option_line(
    active: bool,
    key_hint: &str,
    label: &str,
    theme: &Theme,
) -> Line<'static> {
    let cursor = if active { "\u{25b8} " } else { "  " };
    let key_style = if active {
        theme.role_assistant
    } else {
        theme.dim
    };
    let label_style = if active {
        theme.role_assistant
    } else {
        Style::default()
    };
    Line::from(vec![
        Span::styled(cursor.to_string(), theme.accent),
        Span::styled(format!("[{key_hint}] "), key_style),
        Span::styled(label.to_string(), label_style),
    ])
}

pub(super) fn draw_permission_modal(
    frame: &mut ratatui::Frame,
    composer_area: Rect,
    request: &ApprovalRequest,
    stage: &crate::state::PermissionStage,
    selected: usize,
    later: bool,
    theme: &Theme,
) {
    use crate::state::PermissionStage;

    let labels = ellmgate_app_core::harness::labels::RequestOrigin::of_approval(request).labels();
    let label_width = usize::from((composer_area.width * 66 / 100).saturating_sub(2));
    let mut lines: Vec<Line> = super::harness::label_lines(&labels, label_width, theme)
        .into_iter()
        .chain(std::iter::once(Line::from(vec![
            Span::styled("action  ", theme.dim),
            Span::styled(request.permission.clone(), theme.accent),
        ])))
        .collect();

    match stage {
        PermissionStage::Ask => {
            for pattern in request.patterns.iter().take(3) {
                lines.push(Line::from(Span::styled(pattern.clone(), theme.dim)));
            }
            lines.push(Line::from(""));
            let options = crate::state::options_for(request);
            for (index, option) in options.iter().enumerate() {
                lines.push(permission_option_line(
                    selected == index,
                    option.key_hint(),
                    option.label(request),
                    theme,
                ));
            }
            let shortcuts: Vec<&str> = options.iter().map(|option| option.key_hint()).collect();
            lines.push(Line::from(Span::styled(
                format!(
                    "\u{2191}\u{2193} select \u{b7} Enter confirm \u{b7} {} shortcuts",
                    shortcuts.join("/")
                ),
                theme.dim,
            )));
            if later {
                lines.push(Line::from(Span::styled(
                    format!(
                        "{} \u{b7} back to the message box",
                        super::harness::LATER_HINT
                    ),
                    theme.dim,
                )));
            }
        }
        PermissionStage::ConfirmAlways => {
            lines.push(Line::from(Span::styled(
                crate::state::session_confirm_heading(request),
                theme.tool_err,
            )));
            for pattern in crate::state::session_patterns(request).iter().take(5) {
                lines.push(Line::from(Span::styled(
                    format!("  {pattern}"),
                    theme.accent,
                )));
            }
            lines.push(Line::from(Span::styled(
                crate::state::SESSION_CONFIRM_NOTE,
                theme.dim,
            )));
            lines.push(Line::from(""));
            lines.push(permission_option_line(
                selected == 0,
                "y",
                "confirm for this session",
                theme,
            ));
            lines.push(permission_option_line(
                selected == 1,
                "n/Esc",
                "back",
                theme,
            ));
            lines.push(Line::from(Span::styled(
                "\u{2191}\u{2193} select \u{b7} Enter confirm",
                theme.dim,
            )));
        }
        PermissionStage::Reject { input } => {
            lines.push(Line::from(Span::styled(
                "Reject with guidance for the agent:",
                theme.dim,
            )));
            lines.push(Line::from(vec![
                Span::styled("\u{276f} ", theme.accent),
                Span::raw(input.clone()),
            ]));
            lines.push(Line::from(""));
            lines.push(Line::from(Span::styled(
                "Enter send reason \u{b7} Esc back",
                theme.dim,
            )));
        }
    }

    let height = (lines.len() as u16 + 2).clamp(1, composer_area.y.max(1));
    let modal = anchored_above(composer_area, 66, height);
    frame.render_widget(Clear, modal);

    let block = Block::new()
        .style(Style::default().bg(theme.surface))
        .borders(Borders::ALL)
        .border_style(theme.tool_err)
        .title(" permission required ");
    let inner = block.inner(modal);
    frame.render_widget(block, modal);

    frame.render_widget(
        Paragraph::new(lines)
            .style(Style::default().bg(theme.surface))
            .wrap(Wrap { trim: false }),
        inner,
    );
}

pub(super) const PERSONA_MARKER: &str = "\u{25cf}";

pub(super) fn persona_marker(accent: Option<ratatui::style::Color>) -> Span<'static> {
    match accent {
        Some(colour) => Span::styled(PERSONA_MARKER, Style::new().fg(colour)),
        None => Span::raw(" "),
    }
}

pub(super) fn pane_block(
    title: impl Into<Line<'static>>,
    focused: bool,
    theme: &Theme,
) -> Block<'static> {
    Block::new()
        .borders(Borders::ALL)
        .border_style(theme.border(focused))
        .title(title)
}

pub(super) fn draw_header(frame: &mut ratatui::Frame, area: Rect, app: &AppState, theme: &Theme) {
    let agent = app
        .current_agent()
        .or_else(|| app.default_agent())
        .unwrap_or("build");
    let conn = match app.conn {
        ConnState::Connected => None,
        ConnState::Connecting => Some(("engine connecting\u{2026}", theme.conn_warn)),
        ConnState::Disconnected => Some(("engine offline", theme.conn_err)),
    };
    let mut model = app
        .selected_model
        .as_ref()
        .map(|(_, model)| format!("   {model}"))
        .unwrap_or_default();
    if let Some(variant) = app.selected_variant.as_deref() {
        model.push_str(&format!(" \u{b7}{variant}"));
    }
    let (face, face_style) = if app.conn == ConnState::Disconnected {
        ("[x_x]", theme.conn_err)
    } else if app.pending_permission_count() > 0 {
        ("[?_?]", theme.conn_warn)
    } else if app.retry_status().is_some() {
        ("[>_<]", theme.tool_err)
    } else if app.is_current_busy() || app.is_compacting() {
        (
            ["[o_o]", "[-_-]"][(app.spinner_frame() / 2) % 2],
            theme.accent,
        )
    } else {
        ("[^_^]", theme.conn_ok)
    };
    let mut logo: Vec<Span> = "Ellmgate"
        .chars()
        .enumerate()
        .map(|(index, ch)| {
            let shimmer = app.animations_enabled && index == app.spinner_frame() % 8;
            let style = if shimmer {
                theme.accent.reversed()
            } else {
                theme.accent
            };
            Span::styled(ch.to_string(), style)
        })
        .collect();
    logo.push(Span::styled("  \u{b7}  ", theme.dim));
    let diamond = match app.agent_accent(agent) {
        Some(colour) => theme.role_assistant.fg(colour),
        None => theme.role_assistant,
    };
    logo.push(Span::styled("\u{25c6}", diamond));
    logo.push(Span::styled(format!(" {agent}"), theme.role_assistant));
    logo.push(Span::styled(model, theme.accent));
    if let Some((conn_label, conn_style)) = conn {
        logo.push(Span::styled(format!("   {conn_label}"), conn_style));
    }
    logo.push(Span::styled(format!("   {face}"), face_style));
    let header = Paragraph::new(Line::from(logo)).block(
        Block::new()
            .borders(Borders::ALL)
            .border_style(theme.border_idle),
    );
    frame.render_widget(header, area);
}
