use ellmgate_app_core::render::wrap_words;

use super::*;
use crate::state::{BannerTone, ElevatedBanner, HoldChoice, PolicyHoldView};

const RETRY_LABEL: &str = "Retry";
const CONTINUE_LABEL: &str = "Continue without it";
const HOLD_KEYS: &str =
    "\u{2191}\u{2193} select \u{b7} Enter confirm \u{b7} r/c shortcuts \u{b7} Esc review";
const CONTINUE_ONLY_KEYS: &str = "Enter or c continue \u{b7} Esc review";
const ACKNOWLEDGING: &str = "Telling the engine\u{2026}";

pub(super) fn policy_hold_lines(
    view: &PolicyHoldView,
    width: usize,
    theme: &Theme,
) -> Vec<Line<'static>> {
    let sentence = wrap_words(&view.sentence, width.max(1))
        .into_iter()
        .map(|line| Line::from(Span::styled(line, theme.text)));
    let retry = view.retry.then(|| {
        permission_option_line(view.selected == HoldChoice::Retry, "r", RETRY_LABEL, theme)
    });
    let choices = retry.into_iter().chain([permission_option_line(
        view.selected == HoldChoice::Continue,
        "c",
        CONTINUE_LABEL,
        theme,
    )]);
    let footer = if view.acknowledging {
        Line::from(Span::styled(ACKNOWLEDGING, theme.conn_warn))
    } else if view.retry {
        Line::from(Span::styled(HOLD_KEYS, theme.dim))
    } else {
        Line::from(Span::styled(CONTINUE_ONLY_KEYS, theme.dim))
    };
    sentence
        .chain([Line::from("")])
        .chain(choices)
        .chain([footer])
        .collect()
}

pub(super) fn draw_policy_hold(
    frame: &mut ratatui::Frame,
    composer_area: Rect,
    view: &PolicyHoldView,
    theme: &Theme,
) {
    let probe = anchored_above(composer_area, 66, 1);
    let inner_width = usize::from(probe.width.saturating_sub(2));
    let lines = policy_hold_lines(view, inner_width, theme);
    let height = (lines.len() as u16 + 2).clamp(1, composer_area.y.max(1));
    let modal = anchored_above(composer_area, 66, height);
    frame.render_widget(Clear, modal);
    let border = if view.held {
        theme.conn_warn
    } else {
        theme.accent
    };
    let block = Block::new()
        .style(Style::default().bg(theme.surface))
        .borders(Borders::ALL)
        .border_style(border)
        .title(format!(" {} ", view.title));
    let inner = block.inner(modal);
    frame.render_widget(block, modal);
    frame.render_widget(
        Paragraph::new(lines)
            .style(Style::default().bg(theme.surface))
            .wrap(Wrap { trim: false }),
        inner,
    );
}

fn banner_style(banner: &ElevatedBanner, theme: &Theme) -> Style {
    match banner.tone {
        BannerTone::Warning => theme.conn_warn,
        BannerTone::Calm => theme.accent,
    }
}

pub(super) fn elevated_banner_lines(
    banner: &ElevatedBanner,
    width: u16,
    theme: &Theme,
) -> Vec<Line<'static>> {
    let inner = usize::from(width.saturating_sub(2)).max(1);
    wrap_words(banner.body, inner)
        .into_iter()
        .map(|line| Line::from(Span::styled(line, theme.text)))
        .collect()
}

pub(super) fn split_elevated_banner(
    area: Rect,
    app: &AppState,
    theme: &Theme,
) -> (Option<(Rect, ElevatedBanner, Vec<Line<'static>>)>, Rect) {
    let Some(banner) = app.elevated_banner() else {
        return (None, area);
    };
    let lines = elevated_banner_lines(&banner, area.width, theme);
    let wanted = u16::try_from(lines.len())
        .unwrap_or(u16::MAX)
        .saturating_add(2);
    let height = wanted.min(area.height / 2);
    if height < 3 {
        return (None, area);
    }
    let parts = Layout::vertical([Constraint::Length(height), Constraint::Min(0)]).split(area);
    (Some((parts[0], banner, lines)), parts[1])
}

pub(super) fn draw_elevated_banner(
    frame: &mut ratatui::Frame,
    area: Rect,
    banner: &ElevatedBanner,
    lines: Vec<Line<'static>>,
    theme: &Theme,
) {
    let style = banner_style(banner, theme);
    let block = Block::new()
        .borders(Borders::ALL)
        .border_style(style)
        .title(Span::styled(format!(" {} ", banner.title), style));
    let inner = block.inner(area);
    frame.render_widget(block, area);
    frame.render_widget(Paragraph::new(lines), inner);
}
