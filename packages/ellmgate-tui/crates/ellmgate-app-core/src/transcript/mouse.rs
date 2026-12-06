use crossterm::event::{MouseButton, MouseEvent, MouseEventKind};
use ratatui::layout::{Margin, Position, Rect};

use super::Transcript;
use super::selection::Selection;

impl Transcript {
    pub fn contains_mouse(&self, mouse: MouseEvent) -> bool {
        self.viewport_area
            .inner(Margin::new(1, 1))
            .contains(Position::new(mouse.column, mouse.row))
    }

    pub fn set_viewport_area(&mut self, area: Rect) {
        if self.viewport_area != area && self.selection.is_some() {
            self.clear_selection();
        }
        self.viewport_area = area;
    }

    pub fn set_jump_button_area(&mut self, area: Rect) {
        self.jump_button = area;
    }

    pub fn jump_button_area(&self) -> Rect {
        self.jump_button
    }

    fn on_jump_button(&self, mouse: MouseEvent) -> bool {
        self.is_scrolled_up()
            && self
                .jump_button
                .contains(Position::new(mouse.column, mouse.row))
    }

    pub fn handle_mouse(&mut self, mouse: MouseEvent) -> bool {
        if mouse.kind == MouseEventKind::Down(MouseButton::Left) && self.on_jump_button(mouse) {
            self.clear_selection();
            self.scroll_to_bottom();
            return true;
        }
        let inner = self.viewport_area.inner(Margin::new(1, 1));
        if inner.is_empty() {
            return false;
        }
        let inside = self.contains_mouse(mouse);
        match mouse.kind {
            MouseEventKind::ScrollUp | MouseEventKind::ScrollDown if inside => {
                if mouse.kind == MouseEventKind::ScrollUp {
                    self.scroll_up(3);
                } else {
                    self.scroll_down(3);
                }
                true
            }
            MouseEventKind::Down(MouseButton::Left) if inside && self.content_total > 0 => {
                self.begin_mouse_selection(mouse, inner);
                true
            }
            MouseEventKind::Drag(MouseButton::Left) | MouseEventKind::Up(MouseButton::Left)
                if self
                    .selection
                    .as_ref()
                    .is_some_and(|selection| selection.dragging) =>
            {
                self.continue_mouse_selection(mouse, inner);
                true
            }
            _ => false,
        }
    }

    fn begin_mouse_selection(&mut self, mouse: MouseEvent, inner: Rect) {
        let resume_follow = if self.selection.is_some() || self.pending_selection {
            self.resume_follow
        } else {
            self.at_bottom()
        };
        let point = self.mouse_point(mouse, inner);
        self.pending_selection = false;
        self.selection = Some(Selection::mouse(point, inner.width as usize));
        self.resume_follow = resume_follow;
    }

    fn continue_mouse_selection(&mut self, mouse: MouseEvent, inner: Rect) {
        if matches!(mouse.kind, MouseEventKind::Drag(_)) {
            if mouse.row < inner.y {
                self.scroll_up(1);
            } else if mouse.row >= inner.bottom() {
                self.scroll_down(1);
            }
        }
        let point = self.mouse_point(mouse, inner);
        if let Some(selection) = &mut self.selection {
            selection.cursor = point;
            selection.dragging = !matches!(mouse.kind, MouseEventKind::Up(_));
        }
        if self
            .selection
            .as_ref()
            .is_some_and(Selection::is_collapsed_click)
        {
            self.clear_selection();
        }
    }

    fn mouse_point(&self, mouse: MouseEvent, inner: Rect) -> (usize, usize) {
        let row = mouse.row.clamp(inner.y, inner.bottom() - 1) - inner.y;
        let col = mouse.column.clamp(inner.x, inner.right() - 1) - inner.x;
        (
            (self.top_offset() + row as usize).min(self.content_total.saturating_sub(1)),
            col as usize,
        )
    }
}
