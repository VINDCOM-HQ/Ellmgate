use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use unicode_width::UnicodeWidthStr;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum BlockKey {
    Gap(String),
    Header(String),
    Awaiting(String),
    Part(String),
    Error(String),
    Signature(String),
    Marker,
}

#[derive(Clone, Debug)]
pub(super) struct Block {
    key: BlockKey,
    start: usize,
    len: usize,
}

#[derive(Default)]
pub(super) struct Layout {
    blocks: Vec<Block>,
    total: usize,
}

impl Layout {
    pub(super) fn push(&mut self, key: BlockKey, len: usize) {
        if len > 0 {
            self.blocks.push(Block {
                key,
                start: self.total,
                len,
            });
        }
        self.total += len;
    }

    pub(super) fn total(&self) -> usize {
        self.total
    }

    pub(super) fn into_blocks(self) -> Vec<Block> {
        self.blocks
    }
}

fn locate(blocks: &[Block], row: usize) -> Option<(&BlockKey, usize)> {
    let index = blocks.partition_point(|block| block.start <= row);
    let block = blocks.get(index.checked_sub(1)?)?;
    (row < block.start + block.len).then(|| (&block.key, row - block.start))
}

fn resolve(blocks: &[Block], key: &BlockKey, offset: usize) -> Option<usize> {
    blocks
        .iter()
        .find(|block| &block.key == key)
        .map(|block| block.start + offset.min(block.len - 1))
}

pub(super) fn remap_row(
    previous: &[Block],
    current: &[Block],
    total: usize,
    row: usize,
) -> Option<usize> {
    if previous.is_empty() {
        return (total > 0).then(|| row.min(total - 1));
    }
    let (key, offset) = locate(previous, row)?;
    resolve(current, key, offset)
}

pub(super) struct Selection {
    anchor: (usize, usize),
    pub(super) cursor: (usize, usize),
    pub(super) dragging: bool,
    linewise: bool,
    pub(super) lines: Vec<Line<'static>>,
    width: usize,
}

impl Selection {
    pub(super) fn mouse(point: (usize, usize), width: usize) -> Self {
        Self {
            anchor: point,
            cursor: point,
            dragging: true,
            linewise: false,
            lines: Vec::new(),
            width,
        }
    }

    pub(super) fn linewise(row: usize) -> Self {
        Self {
            anchor: (row, 0),
            cursor: (row, 0),
            dragging: false,
            linewise: true,
            lines: Vec::new(),
            width: usize::MAX,
        }
    }

    pub(super) fn is_linewise(&self) -> bool {
        self.linewise
    }

    pub(super) fn is_collapsed_click(&self) -> bool {
        !self.linewise && !self.dragging && self.anchor == self.cursor
    }

    pub(super) fn rows(&self) -> (usize, usize) {
        let (start, end) = self.bounds();
        (start.0, end.0)
    }

    pub(super) fn remap(&mut self, previous: &[Block], current: &[Block], total: usize) -> bool {
        let anchor = remap_row(previous, current, total, self.anchor.0);
        let cursor = remap_row(previous, current, total, self.cursor.0);
        match (anchor, cursor) {
            (Some(anchor), Some(cursor)) => {
                self.anchor.0 = anchor;
                self.cursor.0 = cursor;
                true
            }
            _ => false,
        }
    }

    fn bounds(&self) -> ((usize, usize), (usize, usize)) {
        (self.anchor.min(self.cursor), self.anchor.max(self.cursor))
    }

    fn row_selected(&self, row: usize) -> bool {
        let (start, end) = self.rows();
        row >= start && row <= end
    }

    fn selected(&self, row: usize, column: usize, width: usize) -> bool {
        let (start, end) = self.bounds();
        column.saturating_add(width) <= self.width
            && self.row_selected(row)
            && (row != start.0 || column + width > start.1)
            && (row != end.0 || column <= end.1)
    }

    pub(super) fn text(&self) -> Option<String> {
        if self.lines.is_empty() {
            return None;
        }
        let (start, end) = self.rows();
        Some(
            self.lines
                .iter()
                .enumerate()
                .skip(start)
                .take(end - start + 1)
                .map(|(row, line)| self.row_text(row, line))
                .collect::<Vec<_>>()
                .join("\n"),
        )
    }

    fn row_text(&self, row: usize, line: &Line<'static>) -> String {
        if self.linewise {
            return line.to_string();
        }
        let mut column = 0;
        let mut text = String::new();
        for grapheme in line.styled_graphemes(Style::default()) {
            let width = grapheme.symbol.width();
            if self.selected(row, column, width) {
                text.push_str(grapheme.symbol);
            }
            column += width;
        }
        text
    }

    pub(super) fn viewport(&self, start: usize, height: usize) -> Vec<Line<'static>> {
        self.lines
            .iter()
            .enumerate()
            .skip(start)
            .take(height)
            .map(|(row, line)| self.highlight(row, line))
            .collect()
    }

    fn highlight(&self, row: usize, line: &Line<'static>) -> Line<'static> {
        if !self.row_selected(row) {
            return line.clone();
        }
        if self.linewise {
            return line
                .clone()
                .patch_style(Style::new().add_modifier(Modifier::REVERSED));
        }
        let mut column = 0;
        let spans = line
            .styled_graphemes(Style::default())
            .map(|grapheme| {
                let width = grapheme.symbol.width();
                let style = if self.selected(row, column, width) {
                    grapheme.style.add_modifier(Modifier::REVERSED)
                } else {
                    grapheme.style
                };
                column += width;
                Span::styled(grapheme.symbol.to_owned(), style)
            })
            .collect::<Vec<_>>();
        Line::from(spans)
    }

    pub(super) fn move_cursor(&mut self, delta: isize) {
        let max = self.lines.len().saturating_sub(1);
        self.cursor.0 = self.cursor.0.saturating_add_signed(delta).min(max);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mouse_selection(
        anchor: (usize, usize),
        cursor: (usize, usize),
        width: usize,
        lines: Vec<Line<'static>>,
    ) -> Selection {
        Selection {
            anchor,
            cursor,
            dragging: false,
            linewise: false,
            lines,
            width,
        }
    }

    #[test]
    fn reverse_multiline_drag_copies_only_highlighted_graphemes() {
        let selection = mouse_selection(
            (1, 2),
            (0, 2),
            30,
            vec![Line::from("a界e\u{301}👩‍💻z"), Line::from("next")],
        );
        assert_eq!(selection.text().as_deref(), Some("界e\u{301}👩‍💻z\nnex"));
        let viewport = selection.viewport(0, 2);
        assert!(
            !viewport[0].spans[0]
                .style
                .add_modifier
                .contains(Modifier::REVERSED)
        );
        assert!(
            viewport[0].spans[1]
                .style
                .add_modifier
                .contains(Modifier::REVERSED)
        );
        assert_eq!(viewport[0].spans[2].content, "e\u{301}");
        assert_eq!(viewport[0].spans[3].content, "👩‍💻");
    }

    #[test]
    fn selection_excludes_text_clipped_by_the_right_edge() {
        let selection = mouse_selection(
            (0, 0),
            (1, 3),
            4,
            vec![Line::from("abc界hidden"), Line::from("done")],
        );
        assert_eq!(selection.text().as_deref(), Some("abc\ndone"));
    }

    #[test]
    fn a_selection_past_the_end_of_its_lines_copies_only_existing_rows() {
        let selection = mouse_selection((1, 0), (9, 9), 30, vec![Line::from("only")]);
        assert_eq!(selection.text().as_deref(), Some(""));
    }

    fn layout(blocks: &[(BlockKey, usize)]) -> (Vec<Block>, usize) {
        let mut layout = Layout::default();
        for (key, len) in blocks {
            layout.push(key.clone(), *len);
        }
        let total = layout.total();
        (layout.into_blocks(), total)
    }

    #[test]
    fn rows_follow_their_block_when_content_above_grows() {
        let part = |id: &str| BlockKey::Part(id.into());
        let (previous, _) = layout(&[(part("a"), 2), (part("b"), 3)]);
        let (current, total) = layout(&[(part("a"), 5), (part("b"), 3), (part("c"), 4)]);
        assert_eq!(remap_row(&previous, &current, total, 3), Some(6));
        assert_eq!(remap_row(&previous, &current, total, 1), Some(1));
    }

    #[test]
    fn rows_clamp_into_a_shrunk_block_and_vanish_with_a_removed_one() {
        let part = |id: &str| BlockKey::Part(id.into());
        let (previous, _) = layout(&[(part("a"), 2), (part("b"), 4)]);
        let (shrunk, total) = layout(&[(part("a"), 2), (part("b"), 1)]);
        assert_eq!(remap_row(&previous, &shrunk, total, 5), Some(2));
        let (removed, total) = layout(&[(part("a"), 2)]);
        assert_eq!(remap_row(&previous, &removed, total, 4), None);
        assert_eq!(remap_row(&previous, &[], 0, 0), None);
    }

    #[test]
    fn rows_without_a_previous_layout_are_clamped_to_the_content() {
        let (current, total) = layout(&[(BlockKey::Marker, 3)]);
        assert_eq!(remap_row(&[], &current, total, 1), Some(1));
        assert_eq!(remap_row(&[], &current, total, 9), Some(2));
        assert_eq!(remap_row(&[], &[], 0, 0), None);
    }
}
