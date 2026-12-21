use super::*;

pub(super) fn draw_export(
    frame: &mut ratatui::Frame,
    area: Rect,
    state: &crate::dialog::ExportState,
    theme: &Theme,
) {
    let modal = centered_rect(area, 72, 11);
    frame.render_widget(Clear, modal);
    let block = Block::new()
        .borders(Borders::ALL)
        .border_style(theme.border_focused)
        .title(" export transcript ");
    let inner = block.inner(modal);
    frame.render_widget(block, modal);

    let field_style = |field: usize| {
        if state.field == field {
            theme.accent
        } else {
            theme.dim
        }
    };
    let check = |on: bool| if on { "[x]" } else { "[ ]" };
    let lines = vec![
        Line::from(vec![
            Span::styled("file  ", field_style(0)),
            Span::styled(
                truncate(&state.filename, inner.width.saturating_sub(8) as usize),
                theme.text,
            ),
            Span::styled(if state.field == 0 { "█" } else { "" }, theme.accent),
        ]),
        Line::from(""),
        Line::from(Span::styled(
            format!("{} include tool calls", check(state.include_tools)),
            field_style(1),
        )),
        Line::from(Span::styled(
            format!("{} include reasoning", check(state.include_reasoning)),
            field_style(2),
        )),
        Line::from(Span::styled(
            format!(
                "{} include assistant metadata",
                check(state.include_metadata)
            ),
            field_style(3),
        )),
        Line::from(Span::styled(
            format!(
                "{} open without saving to file",
                check(state.open_without_saving)
            ),
            field_style(4),
        )),
        Line::from(""),
        Line::from(Span::styled(
            "Tab move · Space toggle · Enter export · Esc cancel",
            theme.dim,
        )),
    ];
    frame.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), inner);
}

pub(super) fn draw_prompt(
    frame: &mut ratatui::Frame,
    area: Rect,
    state: &PromptState,
    theme: &Theme,
) {
    let modal = centered_rect(area, 66, 6);
    frame.render_widget(Clear, modal);
    let block = Block::new()
        .borders(Borders::ALL)
        .border_style(theme.border_focused)
        .title(format!(" {} ", state.title));
    let inner = block.inner(modal);
    frame.render_widget(block, modal);

    let lines = vec![
        Line::from(vec![
            Span::styled("❯ ", theme.accent),
            Span::raw(state.input.clone()),
            Span::styled("█", theme.accent),
        ]),
        Line::from(""),
        Line::from(Span::styled(state.hint.clone(), theme.dim)),
    ];
    frame.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), inner);
}

pub(super) fn draw_confirm(
    frame: &mut ratatui::Frame,
    area: Rect,
    state: &ConfirmState,
    theme: &Theme,
) {
    let modal = centered_rect(area, 60, 7);
    frame.render_widget(Clear, modal);
    let block = Block::new()
        .borders(Borders::ALL)
        .border_style(theme.tool_err)
        .title(format!(" {} ", state.title));
    let inner = block.inner(modal);
    frame.render_widget(block, modal);

    let yes = if state.selected_yes {
        Span::styled(" Yes ", Style::new().reversed().bold())
    } else {
        Span::styled(" Yes ", theme.dim)
    };
    let no = if state.selected_yes {
        Span::styled(" No ", theme.dim)
    } else {
        Span::styled(" No ", Style::new().reversed().bold())
    };
    let lines = vec![
        Line::from(Span::styled(state.body.clone(), theme.accent)),
        Line::from(""),
        Line::from(vec![yes, Span::raw("  "), no]),
        Line::from(""),
        Line::from(Span::styled(
            "y confirm · n/Esc cancel · ←/→ move · Enter select",
            theme.dim,
        )),
    ];
    frame.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), inner);
}

pub(super) fn draw_login(
    frame: &mut ratatui::Frame,
    area: Rect,
    state: &LoginState,
    expiry: Option<&crate::state::SessionExpiryView>,
    theme: &Theme,
    spinner: usize,
    tagline: &str,
) {
    frame.render_widget(Clear, area);
    let title = "Sign in";
    let mut lines: Vec<Line> = vec![
        Line::from(""),
        Line::from(Span::styled("  ◇  ELLMGATE", theme.accent.bold())),
        Line::from(Span::styled(format!("     {tagline}"), theme.dim)),
        Line::from(""),
    ];
    if let Some(view) = expiry {
        lines.extend(crate::ui_availability::expiry_lines(view, theme));
    }
    lines.push(Line::from(Span::styled(format!("  {title}"), theme.accent)));
    lines.push(Line::from(""));
    let frames = [
        '\u{280b}', '\u{2819}', '\u{2839}', '\u{2838}', '\u{283c}', '\u{2834}', '\u{2826}',
        '\u{2827}', '\u{2807}', '\u{280f}',
    ];
    let spin = frames[spinner % frames.len()];
    if let Some(form) = &state.form {
        lines.extend(crate::ui_local_sign_in::password_form_lines(
            state, form, theme, spin,
        ));
        render_login_lines(frame, area, lines);
        return;
    }
    if let (Some(code), None) = (&state.device_code, &state.error) {
        lines.extend(crate::ui_sign_in::device_code_lines(code, now_ms(), theme));
        render_login_lines(frame, area, lines);
        return;
    }
    lines.push(Line::from(Span::styled(
        "  We opened your browser to sign in.",
        theme.dim,
    )));
    lines.push(Line::from(""));
    if let Some(url) = &state.auth_url {
        lines.push(Line::from(Span::styled(
            "  If it did not open, visit:",
            theme.dim,
        )));
        lines.push(Line::from(Span::styled(format!("  {url}"), theme.accent)));
        lines.push(Line::from(""));
    }
    if let Some(error) = &state.error {
        lines.push(Line::from(Span::styled(
            format!("  {error}"),
            theme.tool_err,
        )));
        lines.push(Line::from(""));
        lines.push(Line::from(Span::styled(
            "  Enter / r retry \u{b7} Ctrl+C quit",
            theme.dim,
        )));
    } else {
        lines.push(Line::from(vec![
            Span::styled(format!("  {spin} "), theme.accent),
            Span::styled("Waiting for sign-in to complete\u{2026}", theme.dim),
        ]));
        lines.push(Line::from(""));
        lines.push(Line::from(Span::styled(
            "  Esc cancel \u{b7} Ctrl+C quit",
            theme.dim,
        )));
    }
    render_login_lines(frame, area, lines);
}

pub(super) fn render_login_lines(frame: &mut ratatui::Frame, area: Rect, lines: Vec<Line<'_>>) {
    let inner = Rect {
        x: area.x + 2,
        y: area.y + 1,
        width: area.width.saturating_sub(4),
        height: area.height.saturating_sub(2),
    };
    frame.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), inner);
}

pub(super) fn draw_auth(frame: &mut ratatui::Frame, area: Rect, app: &AppState, theme: &Theme) {
    if let Some(Overlay::Login(state)) = &app.overlay {
        draw_login(
            frame,
            area,
            state,
            app.session_expiry_view().as_ref(),
            theme,
            app.spinner_frame(),
            app.product_tagline(),
        );
    } else {
        draw_auth_connecting(
            frame,
            area,
            theme,
            app.spinner_frame(),
            app.product_tagline(),
        );
    }
}

pub(super) fn draw_auth_connecting(
    frame: &mut ratatui::Frame,
    area: Rect,
    theme: &Theme,
    spinner: usize,
    tagline: &str,
) {
    frame.render_widget(Clear, area);
    let frames = [
        '\u{280b}', '\u{2819}', '\u{2839}', '\u{2838}', '\u{283c}', '\u{2834}', '\u{2826}',
        '\u{2827}', '\u{2807}', '\u{280f}',
    ];
    let spin = frames[spinner % frames.len()];
    let lines = vec![
        Line::from(""),
        Line::from(Span::styled("  \u{25c7}  ELLMGATE", theme.accent.bold())),
        Line::from(Span::styled(format!("     {tagline}"), theme.dim)),
        Line::from(""),
        Line::from(vec![
            Span::styled(format!("  {spin} "), theme.accent),
            Span::styled("Connecting to the admin console\u{2026}", theme.dim),
        ]),
    ];
    let inner = Rect {
        x: area.x + 2,
        y: area.y + 1,
        width: area.width.saturating_sub(4),
        height: area.height.saturating_sub(2),
    };
    frame.render_widget(Paragraph::new(lines), inner);
}

pub(super) fn draw_config_gate(
    frame: &mut ratatui::Frame,
    area: Rect,
    state: &ConfigState,
    theme: &Theme,
    spinner: usize,
) {
    let modal = centered_rect(area, 68, 12);
    frame.render_widget(Clear, modal);
    let title = match state {
        ConfigState::Provisioning => " Configuring ",
        ConfigState::LicenseBlocked { .. } => " Licence blocked ",
        ConfigState::NoModels { .. } => " No models configured ",
        ConfigState::Failed { .. } => " Configuration error ",
        ConfigState::EngineUpdateRequired => " Update required ",
        ConfigState::Ready => " Ready ",
    };
    let block = Block::new()
        .borders(Borders::ALL)
        .border_style(theme.border_focused)
        .title(title);
    let inner = block.inner(modal);
    frame.render_widget(block, modal);

    let mut lines: Vec<Line> = vec![
        Line::from(Span::styled("  \u{25c7}  ELLMGATE", theme.accent.bold())),
        Line::from(""),
    ];
    match state {
        ConfigState::Provisioning => {
            let frames = [
                '\u{280b}', '\u{2819}', '\u{2839}', '\u{2838}', '\u{283c}', '\u{2834}', '\u{2826}',
                '\u{2827}', '\u{2807}', '\u{280f}',
            ];
            let spin = frames[spinner % frames.len()];
            lines.push(Line::from(vec![
                Span::styled(format!("{spin} "), theme.accent),
                Span::styled("Applying your organisation's configuration...", theme.dim),
            ]));
            lines.push(Line::from(""));
            lines.push(Line::from(Span::styled("q quit", theme.dim)));
        }
        ConfigState::LicenseBlocked { message } | ConfigState::NoModels { message } => {
            lines.push(Line::from(Span::styled(message.clone(), theme.text)));
            lines.push(Line::from(""));
            lines.push(Line::from(Span::styled(
                "Enter / r retry \u{b7} q quit",
                theme.dim,
            )));
        }
        ConfigState::Failed { message, .. } => {
            lines.push(Line::from(Span::styled(message.clone(), theme.tool_err)));
            lines.push(Line::from(""));
            lines.push(Line::from(Span::styled(
                "Check your connection, then Enter / r retry \u{b7} q quit",
                theme.dim,
            )));
        }
        ConfigState::EngineUpdateRequired => {
            lines.push(Line::from(Span::styled(
                ellmgate_app_core::policy_text::ENGINE_UPDATE_REQUIRED_MESSAGE,
                theme.text,
            )));
            lines.push(Line::from(""));
            lines.push(Line::from(Span::styled("q quit", theme.dim)));
        }
        ConfigState::Ready => {}
    }
    frame.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), inner);
}

pub(super) fn draw_toast(frame: &mut ratatui::Frame, area: Rect, text: &str, theme: &Theme) {
    if area.height < 4 || area.width < 8 {
        return;
    }
    let width = (text.chars().count() as u16 + 4).min(area.width);
    let rect = Rect {
        x: area.x + area.width.saturating_sub(width + 1),
        y: area.y + 1,
        width,
        height: 3,
    };
    frame.render_widget(Clear, rect);
    let block = Block::new()
        .borders(Borders::ALL)
        .border_style(theme.border_focused);
    frame.render_widget(
        Paragraph::new(Line::from(Span::styled(format!(" {text} "), theme.accent))).block(block),
        rect,
    );
}

pub(super) fn draw_picker(
    frame: &mut ratatui::Frame,
    area: Rect,
    picker: &PickerState,
    theme: &Theme,
) {
    draw_picker_rows(frame, area, picker, theme, false);
}

pub(super) fn draw_todos_picker(
    frame: &mut ratatui::Frame,
    area: Rect,
    picker: &PickerState,
    theme: &Theme,
) {
    draw_picker_rows(frame, area, picker, theme, true);
}

fn draw_picker_rows(
    frame: &mut ratatui::Frame,
    area: Rect,
    picker: &PickerState,
    theme: &Theme,
    wrap_labels: bool,
) {
    if area.height == 0 || area.width == 0 {
        return;
    }
    let height = (area.height * 7 / 10).clamp(4u16.min(area.height), area.height);
    let modal = centered_rect(area, 72, height);
    frame.render_widget(Clear, modal);

    let block = Block::new()
        .borders(Borders::ALL)
        .border_style(theme.border_focused)
        .title(format!(" {} ", picker.title));
    let inner = block.inner(modal);
    frame.render_widget(block, modal);

    let rows = Layout::vertical([Constraint::Length(1), Constraint::Min(0)]).split(inner);
    frame.render_widget(
        Paragraph::new(Line::from(vec![
            Span::styled("❯ ", theme.accent),
            Span::raw(picker.query.clone()),
        ])),
        rows[0],
    );

    let accented = picker.items.iter().any(|item| item.accent.is_some());
    let mut selected = 0usize;
    let items: Vec<ListItem> = picker
        .visible()
        .enumerate()
        .map(|(position, (is_selected, item))| {
            if is_selected {
                selected = position;
            }
            if !item.selectable {
                return ListItem::new(Line::from(Span::styled(
                    item.label.clone().to_uppercase(),
                    theme.accent,
                )));
            }
            if wrap_labels {
                let width = usize::from(rows[1].width).max(1);
                let bold = Span::styled(item.detail.clone(), theme.dim);
                let mut lines = vec![Line::from(bold)];
                lines.extend(
                    ellmgate_app_core::render::wrap_words(&item.label, width)
                        .into_iter()
                        .map(Line::from),
                );
                return ListItem::new(lines);
            }
            let mut spans = vec![Span::raw("  ")];
            if accented {
                spans.push(persona_marker(item.accent));
                spans.push(Span::raw(" "));
            }
            spans.push(Span::raw(item.label.clone()));
            if !item.detail.is_empty() {
                spans.push(Span::styled(format!("   {}", item.detail), theme.dim));
            }
            ListItem::new(Line::from(spans))
        })
        .collect();

    let list = List::new(items).highlight_style(Style::new().reversed().bold());
    let mut list_state = ListState::default();
    if picker.filtered.is_empty() {
        list_state.select(None);
    } else {
        list_state.select(Some(selected));
    }
    frame.render_stateful_widget(list, rows[1], &mut list_state);
}
