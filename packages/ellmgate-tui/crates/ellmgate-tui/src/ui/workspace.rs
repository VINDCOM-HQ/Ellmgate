use super::*;

#[cfg(test)]
#[path = "workspace_tests.rs"]
mod tests;

pub(super) const HOME_COMMAND_HINT: &str =
    "  /  commands   \u{b7}   /resume  open a previous session   \u{b7}   /help  keys";

pub(super) fn draw_transcript(
    frame: &mut ratatui::Frame,
    area: Rect,
    app: &AppState,
    lines: Option<Vec<Line<'static>>>,
    theme: &Theme,
) {
    let selecting = app
        .transcript
        .as_ref()
        .is_some_and(|transcript| transcript.selection_active());
    let title = match &app.transcript {
        Some(transcript) if selecting => {
            format!(
                " select · {} · right-click/Ctrl+C copy · Esc cancel ",
                short(&transcript.session_id)
            )
        }
        Some(transcript) => format!(" transcript · {} ", short(&transcript.session_id)),
        None => String::from(" start "),
    };
    let rail = if selecting {
        theme.accent
    } else if app.is_current_busy() {
        theme.conn_warn
    } else if app.focus == Focus::Transcript {
        theme.border_focused
    } else {
        theme.border_idle
    };
    let block = Block::new()
        .borders(Borders::ALL)
        .border_style(rail)
        .title(title);

    let content = match lines {
        Some(lines) if !lines.is_empty() => lines,
        Some(_) => vec![Line::from(Span::styled(
            "(no renderable content yet)",
            theme.dim,
        ))],
        None => {
            vec![
                Line::from(""),
                Line::from(Span::styled("  \u{25c7}  ELLMGATE", theme.accent.bold())),
                Line::from(Span::styled(
                    format!("     {}", app.product_tagline()),
                    theme.dim,
                )),
                Line::from(""),
                Line::from(Span::styled(
                    "  Type a message below to start a new session.",
                    theme.text,
                )),
                Line::from(Span::styled(HOME_COMMAND_HINT, theme.dim)),
                Line::from(""),
                Line::from(Span::styled(
                    format!("  \u{1f4a1} {}", app.home_tip()),
                    theme.reasoning,
                )),
            ]
        }
    };

    frame.render_widget(Paragraph::new(content).block(block), area);

    if app.show_scrollbar
        && let Some(transcript) = &app.transcript
    {
        let total = transcript.content_total();
        let view = transcript.viewport_height();
        if total > view {
            let mut scrollbar_state = ratatui::widgets::ScrollbarState::new(total - view)
                .position(transcript.top_offset());
            let scrollbar = ratatui::widgets::Scrollbar::new(
                ratatui::widgets::ScrollbarOrientation::VerticalRight,
            )
            .begin_symbol(None)
            .end_symbol(None)
            .thumb_style(rail);
            frame.render_stateful_widget(scrollbar, area, &mut scrollbar_state);
        }
    }

    if let Some(transcript) = &app.transcript {
        crate::ui_jump_to_live::draw_jump_button(frame, transcript, theme);
    }

    if let Some(breadcrumb) = app.subagent_breadcrumb()
        && area.height > 2
    {
        let bar = Rect {
            x: area.x + 1,
            y: area.y,
            width: area.width.saturating_sub(2),
            height: 1,
        };
        frame.render_widget(Clear, bar);
        frame.render_widget(
            Paragraph::new(Line::from(Span::styled(
                format!(
                    " {} ",
                    truncate(&breadcrumb, bar.width.saturating_sub(2) as usize)
                ),
                theme.role_assistant,
            ))),
            bar,
        );
    }

    let scrolled_up = app
        .transcript
        .as_ref()
        .map(|transcript| transcript.scroll > 0)
        .unwrap_or(false);
    let count = app.pending_permission_count();
    if count > 0 && scrolled_up && area.height > 2 {
        let banner = Rect {
            x: area.x + 1,
            y: area.y + 1,
            width: area.width.saturating_sub(2),
            height: 1,
        };
        frame.render_widget(Clear, banner);
        let text = format!(
            " ⚠ {count} approval{} pending below · G to jump ",
            if count == 1 { "" } else { "s" }
        );
        frame.render_widget(
            Paragraph::new(Line::from(Span::styled(text, theme.conn_warn))),
            banner,
        );
    }

    if app.is_compacting() && area.height > 3 {
        let marker = Rect {
            x: area.x + 1,
            y: area.y + area.height.saturating_sub(2),
            width: area.width.saturating_sub(2),
            height: 1,
        };
        frame.render_widget(Clear, marker);
        let elapsed = app
            .compacting_since_ms()
            .map(|start| now_ms().saturating_sub(start) / 1000)
            .unwrap_or(0);
        let label = format!(" compacting context · {elapsed}s ");
        let bar_width = (marker.width as usize).saturating_sub(label.chars().count());
        let position = if bar_width > 0 {
            (app.spinner_frame() * 2) % bar_width
        } else {
            0
        };
        let mut spans: Vec<Span> = Vec::with_capacity(bar_width + 1);
        for column in 0..bar_width {
            let lit = (column as isize - position as isize).unsigned_abs() < 3;
            spans.push(Span::styled(
                String::from("─"),
                if lit { theme.accent } else { theme.dim },
            ));
        }
        spans.push(Span::styled(label, theme.conn_warn));
        frame.render_widget(
            Paragraph::new(Line::from(spans)).alignment(ratatui::layout::Alignment::Center),
            marker,
        );
    }

    let queued = app.queued_messages();
    if !queued.is_empty() && area.height > 4 {
        let shown = queued.len().min(3) as u16;
        let ghost = Rect {
            x: area.x + 1,
            y: area.y + area.height.saturating_sub(1 + shown),
            width: area.width.saturating_sub(2),
            height: shown,
        };
        frame.render_widget(Clear, ghost);
        let lines: Vec<Line> = queued
            .iter()
            .take(3)
            .map(|text| {
                Line::from(vec![
                    Span::styled(" QUEUED ", Style::new().reversed()),
                    Span::styled(
                        format!(
                            " {}",
                            truncate(text, ghost.width.saturating_sub(10) as usize)
                        ),
                        theme.dim,
                    ),
                ])
            })
            .collect();
        frame.render_widget(Paragraph::new(lines), ghost);
    }
}

pub(super) fn draw_shell(frame: &mut ratatui::Frame, area: Rect, app: &AppState, theme: &Theme) {
    let Some(shell) = &app.shell else {
        return;
    };
    let block = pane_block(format!(" shell · {} ", short(&shell.pty_id)), false, theme);
    let inner = block.inner(area);
    frame.render_widget(block, area);

    let rows = inner.height.max(1) as usize;
    let lines: Vec<Line> = shell
        .output
        .lines()
        .rev()
        .take(rows)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .map(|line| {
            Line::from(Span::styled(
                truncate(line, inner.width as usize),
                theme.text,
            ))
        })
        .collect();
    frame.render_widget(Paragraph::new(lines), inner);
}

pub(super) fn draw_composer(frame: &mut ratatui::Frame, area: Rect, app: &AppState, theme: &Theme) {
    if app.shell.is_some() {
        let block = pane_block(String::from(" $ shell input "), true, theme);
        let inner = block.inner(area);
        frame.render_widget(block, area);
        frame.render_widget(&app.composer, inner);
        return;
    }
    let label = app.current_agent().unwrap_or("Shell");
    let title = if app.vim_enabled {
        let mode = if app.vim_visual {
            "VISUAL"
        } else if app.vim_normal {
            "NORMAL"
        } else {
            "INSERT"
        };
        agent_title(app, label, &format!(" · {mode}"))
    } else if app.shell_mode {
        Line::from(" ! shell command ")
    } else if let Some(title) = app.busy_title(app.spinner_char()) {
        Line::from(title)
    } else {
        agent_title(app, label, "")
    };
    let block = pane_block(title, app.focus == Focus::Composer, theme);
    let inner = block.inner(area);
    frame.render_widget(block, area);
    frame.render_widget(&app.composer, inner);
}

fn agent_title(app: &AppState, label: &str, suffix: &str) -> Line<'static> {
    let text = format!(" {label}{suffix} ");
    match app.agent_accent(label) {
        Some(colour) => Line::from(vec![
            Span::raw(" "),
            persona_marker(Some(colour)),
            Span::raw(text),
        ]),
        None => Line::from(text),
    }
}

pub(super) fn draw_reverse_search(
    frame: &mut ratatui::Frame,
    area: Rect,
    app: &AppState,
    theme: &Theme,
) {
    let Some(reverse) = &app.reverse_search else {
        return;
    };
    let matched = app.reverse_current().unwrap_or_default();
    let rect = Rect {
        x: area.x,
        y: area.y.saturating_sub(1),
        width: area.width,
        height: 1,
    };
    frame.render_widget(Clear, rect);
    let line = Line::from(vec![
        Span::styled("(reverse-i-search)'", theme.dim),
        Span::styled(reverse.query.clone(), theme.accent),
        Span::styled("': ", theme.dim),
        Span::styled(
            truncate(&matched, rect.width.saturating_sub(20) as usize),
            theme.text,
        ),
    ]);
    frame.render_widget(Paragraph::new(line), rect);
}

pub(super) fn draw_completion_popup(
    frame: &mut ratatui::Frame,
    composer_area: Rect,
    entries: &[String],
    selected: usize,
    title: &str,
    theme: &Theme,
) {
    let shown = entries.len().min(8) as u16;
    let height = (shown + 2).min(composer_area.y.max(1));
    let width = composer_area.width;
    let rect = Rect {
        x: composer_area.x,
        y: composer_area.y.saturating_sub(height),
        width,
        height,
    };
    frame.render_widget(Clear, rect);

    let items: Vec<ListItem> = entries
        .iter()
        .take(8)
        .map(|entry| {
            ListItem::new(Line::from(Span::raw(truncate(
                entry,
                width.saturating_sub(2) as usize,
            ))))
        })
        .collect();
    let list = List::new(items)
        .block(
            Block::new()
                .borders(Borders::ALL)
                .border_style(theme.border_focused)
                .title(title.to_string()),
        )
        .highlight_style(Style::new().reversed().bold());
    let mut list_state = ListState::default();
    list_state.select(Some(selected.min(7)));
    frame.render_stateful_widget(list, rect, &mut list_state);
}

pub(super) fn draw_sidebar(frame: &mut ratatui::Frame, area: Rect, app: &AppState, theme: &Theme) {
    let block = pane_block(String::from(" workspace "), false, theme);
    let inner = block.inner(area);
    frame.render_widget(block, area);

    let width = inner.width as usize;
    let mut lines: Vec<Line> = Vec::new();

    lines.push(Line::from(Span::styled("WORKSPACE", theme.accent)));
    if let Some(transcript) = &app.transcript
        && let Some(session) = app
            .sessions
            .iter()
            .find(|session| session.id == transcript.session_id)
    {
        lines.push(Line::from(Span::styled("  CWD", theme.dim)));
        let cwd = transcript
            .current_cwd()
            .unwrap_or(session.workspace_path.as_str());
        lines.push(Line::from(Span::styled(
            format!(
                "  {}",
                truncate_path(&display_cwd(cwd), width.saturating_sub(2))
            ),
            theme.text,
        )));
        lines.push(Line::from(""));
        lines.push(Line::from(Span::styled("SOURCE CONTROL", theme.accent)));
        match &app.vcs_branch {
            Some(branch) => lines.push(Line::from(Span::styled(
                format!("  \u{2387} {}", truncate(branch, width.saturating_sub(4))),
                theme.role_assistant,
            ))),
            None => lines.push(Line::from(Span::styled("  not tracked", theme.dim))),
        }
    }

    if let Some(transcript) = &app.transcript {
        let todos = transcript.latest_todos();
        if !todos.is_empty() {
            let done = todos
                .iter()
                .filter(|(_, status)| status == "completed")
                .count();
            lines.push(Line::from(""));
            lines.push(Line::from(Span::styled(
                format!("PLAN  {done}/{}", todos.len()),
                theme.accent,
            )));
            for (content, status) in todos.iter().take(6) {
                let (marker, style) = match status.as_str() {
                    "completed" => ("☑", theme.diff_add),
                    "in_progress" => ("◐", theme.tool),
                    "cancelled" => ("☒", theme.dim),
                    _ => ("☐", theme.dim),
                };
                let label = ellmgate_app_core::untrusted_text::plain_text(content, 1000)
                    .unwrap_or_default();
                lines.push(Line::from(Span::styled(
                    format!("  {marker} {}", truncate(&label, width.saturating_sub(4))),
                    style,
                )));
            }
            if todos.len() > 6 {
                lines.push(Line::styled(
                    format!("  +{} more · /todos", todos.len() - 6),
                    theme.dim,
                ));
            }
        }

        let files = &app.session_diff;
        if !files.is_empty() {
            lines.push(Line::from(""));
            lines.push(Line::from(Span::styled(
                format!("CHANGES  {}", files.len()),
                theme.accent,
            )));
            for (file, additions, deletions) in files.iter().take(6) {
                let counts = if *additions > 0 || *deletions > 0 {
                    format!("+{additions} -{deletions} ")
                } else {
                    String::new()
                };
                let name = truncate(file, width.saturating_sub(4 + counts.len()));
                lines.push(Line::from(vec![
                    Span::styled("  ", theme.dim),
                    Span::styled(counts, theme.tool_ok),
                    Span::styled(name, theme.patch),
                ]));
            }
        }

        let tools = transcript.recent_tools(5);
        if !tools.is_empty() {
            lines.push(Line::from(""));
            lines.push(Line::from(Span::styled("TOOLS", theme.accent)));
            for (tool, status) in &tools {
                let (glyph, style) = match status.as_str() {
                    "completed" => ("✔", theme.tool_ok),
                    "error" => ("✖", theme.tool_err),
                    "running" | "pending" => ("▸", theme.tool),
                    _ => ("·", theme.dim),
                };
                lines.push(Line::from(Span::styled(
                    format!("  {glyph} {}", truncate(tool, width.saturating_sub(4))),
                    style,
                )));
            }
        }
    }

    let tree = super::harness::sub_agent_lines(app, width, theme);
    let children = if tree.is_empty() {
        app.current_child_sessions()
    } else {
        Vec::new()
    };
    lines.extend(tree);
    if !children.is_empty() {
        lines.push(Line::from(""));
        lines.push(Line::from(Span::styled(
            format!("AGENTS  {}", children.len()),
            theme.accent,
        )));
        for child in children.iter().take(6) {
            let running = app.session_is_busy(child);
            let glyph = if running { "▸" } else { "·" };
            lines.push(Line::from(Span::styled(
                format!(
                    "  {glyph} {}",
                    truncate(&app.session_title(child), width.saturating_sub(4))
                ),
                if running { theme.tool } else { theme.dim },
            )));
        }
    }

    lines.push(Line::from(""));
    lines.push(Line::from(Span::styled("──────", theme.dim)));
    if let Some(percent) = app.context_percent() {
        lines.push(Line::from(Span::styled(
            format!("CTX  {percent}%"),
            context_gauge_style(percent, theme),
        )));
    }
    if app.auto_compaction_off_by_organisation {
        lines.push(Line::from(Span::styled(
            truncate(AUTO_COMPACTION_OFF_LABEL, width),
            theme.dim,
        )));
    }
    if let Some(transcript) = &app.transcript {
        let cost = transcript.total_cost();
        let cost_lines = super::harness::cost_lines(app, theme).unwrap_or_else(|| {
            vec![Line::from(Span::styled(
                format!("COST  ${cost:.4}"),
                theme.dim,
            ))]
        });
        let tok_label = match (transcript.context_used(), app.context_limit()) {
            (Some(used), Some(limit)) => {
                format!("TOK  {}/{}", human_count(used), human_count(limit))
            }
            (Some(used), None) => format!("TOK  {}", human_count(used)),
            (None, _) => format!("TOK  {}", human_count(transcript.total_output_tokens())),
        };
        lines.push(Line::from(Span::styled(tok_label, theme.dim)));
        lines.extend(cost_lines);
    }

    frame.render_widget(Paragraph::new(lines), inner);
}

pub(super) fn draw_footer(frame: &mut ratatui::Frame, area: Rect, app: &AppState, theme: &Theme) {
    let mut spans: Vec<Span> = Vec::new();

    if app.accessibility {
        let status = if app.pending_permission_count() > 0 {
            "awaiting approval"
        } else if app.current_session_held() {
            "sending paused by organisation policy"
        } else if app.is_current_busy() {
            "responding"
        } else {
            "ready"
        };
        spans.push(Span::styled(format!(" status: {status} ·"), theme.accent));
    }

    if app.is_current_busy() {
        spans.push(Span::styled(
            format!(" {} ", app.spinner_char()),
            theme.conn_warn,
        ));
    } else {
        spans.push(Span::raw(" "));
    }

    let perms = app.blocking_permission_count();
    if perms > 0 {
        spans.push(Span::styled(format!("  ⚠ {perms} PERM"), theme.tool_err));
    }

    let waiting = app.waiting_count();
    if waiting > 0 && app.blocking_permission().is_none() {
        spans.push(Span::styled(
            format!("  ⚠ {waiting} waiting · Ctrl+L"),
            theme.conn_warn,
        ));
    }

    if app.current_session_held() {
        spans.push(Span::styled(
            format!("  ⚠ {}", crate::state::POLICY_HOLD_LABEL),
            theme.tool_err,
        ));
    }

    let queued = app.queued_count();
    if queued > 0 {
        spans.push(Span::styled(format!("  [{queued} queued]"), theme.accent));
    }

    let unread = app.unread_notifications();
    if unread > 0 {
        spans.push(Span::styled(format!("  ✦ {unread}"), theme.conn_warn));
    }

    if let Some(station) = app.mcp_station() {
        spans.push(Span::styled(
            format!("  {}", station.text),
            mcp_tone_style(station.tone, theme),
        ));
    }

    if let Some(percent) = app.context_percent() {
        spans.push(Span::styled(
            format!("  CTX {percent}%"),
            context_gauge_style(percent, theme),
        ));
        if let Some(cost) = app.session_cost_total()
            && cost > 0.0
        {
            spans.push(Span::styled(
                format!(" · {}", ellmgate_app_core::harness::cost::usd(cost)),
                theme.dim,
            ));
        }
    }

    if let Some(block) = &app.usage_block {
        spans.push(Span::styled(
            format!("  {}", block.footer_label()),
            theme.tool_err,
        ));
    }

    if app.auto_compaction_off_by_organisation {
        spans.push(Span::styled(
            format!("  {AUTO_COMPACTION_OFF_LABEL}"),
            theme.dim,
        ));
    }

    if app.accessibility {
        spans.push(Span::styled("  A11Y", theme.accent));
    }

    if app.is_compacting() {
        spans.push(Span::styled(
            format!("  {} compacting", app.spinner_char()),
            theme.conn_warn,
        ));
    }

    if let Some(retry) = app.retry_status() {
        let message = truncate(&retry.message, 30);
        let countdown = retry
            .next_ms
            .map(|next| next.saturating_sub(now_ms()).div_ceil(1000))
            .filter(|seconds| *seconds > 0)
            .map(|seconds| format!(" · retrying in {seconds}s"))
            .unwrap_or_default();
        spans.push(Span::styled(
            format!("  ⟳ retry {}{countdown} · {message}", retry.attempt),
            theme.tool_err,
        ));
    }

    if let Some(transcript) = &app.transcript
        && transcript.scroll > 0
    {
        spans.push(Span::styled("  ↓ G bottom", theme.conn_warn));
    }

    spans.push(Span::styled(format!("   {}", footer_hint(app)), theme.dim));

    frame.render_widget(Paragraph::new(Line::from(spans)), area);
}

pub(super) fn context_gauge_style(percent: u8, theme: &Theme) -> Style {
    if percent >= 85 {
        theme.conn_err
    } else if percent >= 60 {
        theme.conn_warn
    } else {
        theme.conn_ok
    }
}

pub(super) fn footer_hint(app: &AppState) -> &'static str {
    if app.blocking_permission().is_some() {
        app.permission_key_hint()
    } else if let Some(view) = app.policy_hold_view() {
        if view.retry {
            "r retry · c continue · esc review"
        } else {
            "c continue · esc review"
        }
    } else if app.current_session_held() {
        "sending paused · enter to choose retry or continue"
    } else if app.shell_mode {
        "! shell · enter run · esc cancel"
    } else if app.shell.is_some() {
        "esc close · ^d eof · enter run"
    } else if app.reverse_search.is_some() {
        "^r older · enter accept · esc cancel"
    } else if app.queued_count() > 0 {
        "↑ retract · tab/enter queue · esc interrupt"
    } else if app.is_current_busy() {
        "esc interrupt · tab/enter queue"
    } else if app.focus == Focus::Sessions {
        "i to compose · enter open · esc/q quit (press again to confirm)"
    } else if app.focus == Focus::Transcript {
        "drag to select · right-click copy · j/k scroll · i compose · esc sessions"
    } else {
        "Tab / Shift+Tab switch agent · / commands · @ files"
    }
}

pub(super) fn human_count(n: u64) -> String {
    if n >= 1_000_000 {
        format!("{:.1}M", n as f64 / 1_000_000.0)
    } else if n >= 1_000 {
        format!("{:.1}k", n as f64 / 1_000.0)
    } else {
        n.to_string()
    }
}

pub(super) fn short(id: &str) -> String {
    id.chars().take(18).collect()
}

pub(crate) fn truncate(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let cut = max.saturating_sub(1);
    let mut out: String = text.chars().take(cut).collect();
    out.push('…');
    out
}

pub(super) fn display_cwd(path: &str) -> String {
    if let Ok(home) = std::env::var("HOME")
        && !home.is_empty()
    {
        if path == home {
            return String::from("~");
        }
        if let Some(rest) = path.strip_prefix(&format!("{home}/")) {
            return format!("~/{rest}");
        }
    }
    path.to_string()
}

pub(super) fn truncate_path(path: &str, max: usize) -> String {
    let count = path.chars().count();
    if count <= max {
        return path.to_string();
    }
    if max <= 1 {
        return "…".to_string();
    }
    let tail: String = path.chars().skip(count - (max - 1)).collect();
    format!("…{tail}")
}
