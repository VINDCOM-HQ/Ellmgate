use ratatui::layout::Rect;
use ratatui::style::Stylize;
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;

use crate::theme::Theme;
use crate::transcript::Transcript;

const JUMP_LABEL: &str = " \u{2193} Jump to live ";
const JUMP_LABEL_UNSEEN: &str = " \u{2193} New output \u{b7} jump to live ";

fn label(transcript: &Transcript) -> Option<&'static str> {
    if !transcript.is_scrolled_up() || transcript.selection_active() {
        return None;
    }
    Some(if transcript.has_unseen_below() {
        JUMP_LABEL_UNSEEN
    } else {
        JUMP_LABEL
    })
}

pub(crate) fn jump_button_area(area: Rect, transcript: &Transcript) -> Rect {
    let Some(text) = label(transcript) else {
        return Rect::default();
    };
    let width = text.chars().count() as u16;
    if area.height < 3 || area.width < width.saturating_add(4) {
        return Rect::default();
    }
    Rect {
        x: area.x + (area.width - width) / 2,
        y: area.bottom() - 1,
        width,
        height: 1,
    }
}

pub(crate) fn draw_jump_button(frame: &mut ratatui::Frame, transcript: &Transcript, theme: &Theme) {
    let area = transcript.jump_button_area();
    let Some(text) = label(transcript) else {
        return;
    };
    if area.is_empty() {
        return;
    }
    frame.render_widget(
        Paragraph::new(Line::from(Span::styled(
            text,
            theme.accent.reversed().bold(),
        ))),
        area,
    );
}
