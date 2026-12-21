use std::collections::HashMap;

use ratatui::text::{Line, Span};

use super::selection::{self, BlockKey, Layout, Selection};
use super::{Transcript, is_awaiting_first_block, relative_time};
use crate::message_view::{BlockView, Entry, ToolView};
use crate::render;
use crate::theme::Theme;

pub struct RenderContext<'a> {
    pub details: bool,
    pub spinner: &'a str,
    pub pending_call_id: Option<&'a str>,
    pub revert_message_id: Option<&'a str>,
    pub diff_wrap: bool,
    pub conceal: bool,
    pub show_thinking: bool,
    pub show_timestamps: bool,
}

type SignatureKey = (Option<String>, Option<String>, Option<String>);

fn signature_key(entry: &Entry) -> SignatureKey {
    (
        entry.provider_id().map(str::to_string),
        entry.model_id().map(str::to_string),
        entry.agent().map(str::to_string),
    )
}

fn signatures(
    messages: &[Entry],
    visible_count: usize,
    theme: &Theme,
) -> HashMap<usize, Vec<Line<'static>>> {
    let assistant_indices: Vec<usize> = messages
        .iter()
        .take(visible_count)
        .enumerate()
        .filter(|(_, entry)| {
            entry.is_assistant() && entry.model_id().is_some() && entry.completed_at().is_some()
        })
        .map(|(index, _)| index)
        .collect();
    let mut signatures = HashMap::new();
    let mut previous_key: Option<SignatureKey> = None;
    for (position, &index) in assistant_indices.iter().enumerate() {
        let entry = &messages[index];
        let key = signature_key(entry);
        let changed = previous_key.as_ref() != Some(&key);
        let is_last = position + 1 == assistant_indices.len();
        if changed || is_last {
            let model = entry.model_id().unwrap_or("model");
            let mut label = match entry.agent() {
                Some(agent) => format!("  ◆ {agent} · ⌘ {model}"),
                None => format!("  ⌘ {model}"),
            };
            if let Some(seconds) = entry.duration_seconds() {
                label.push_str(&format!(" · {seconds:.1}s"));
            }
            signatures.insert(index, vec![Line::from(Span::styled(label, theme.dim))]);
        }
        previous_key = Some(key);
    }
    signatures
}

fn revert_marker(reverted: usize, theme: &Theme) -> Vec<Line<'static>> {
    if reverted == 0 {
        return Vec::new();
    }
    vec![
        Line::from(""),
        Line::from(Span::styled(
            format!(
                "  ⟲ {reverted} message{} reverted · /redo to restore",
                if reverted == 1 { "" } else { "s" }
            ),
            theme.conn_warn,
        )),
    ]
}

struct Window {
    start: usize,
    end: usize,
    idx: usize,
    out: Vec<Line<'static>>,
}

impl Window {
    fn push(&mut self, line: &Line<'static>) -> bool {
        if (self.start..self.end).contains(&self.idx) {
            self.out.push(line.clone());
        }
        self.idx += 1;
        self.idx >= self.end
    }

    fn push_all(&mut self, lines: &[Line<'static>]) -> bool {
        if self.idx + lines.len() <= self.start {
            self.idx += lines.len();
            return false;
        }
        lines.iter().any(|line| self.push(line))
    }
}

impl Transcript {
    fn refresh_cache(&mut self, theme: &Theme, ctx: &RenderContext) {
        let Self {
            messages,
            cache,
            child_summaries,
            ..
        } = self;
        for block in messages.iter().flat_map(|entry| entry.blocks.iter()) {
            let tool = block.tool();
            let pending =
                tool.is_some_and(|tool| Some(tool.call_id.as_str()) == ctx.pending_call_id);
            let animated = tool.is_some_and(ToolView::is_active);
            let stale = pending
                || animated
                || cache.dirty.contains(block.block_id())
                || !cache.parts.contains_key(block.block_id());
            if !stale {
                continue;
            }
            let child_summary = tool
                .and_then(ToolView::task_child_session)
                .and_then(|child| child_summaries.get(child))
                .map(String::as_str);
            let opts = render::PartRender {
                details: ctx.details,
                spinner: ctx.spinner,
                pending,
                diff_wrap: ctx.diff_wrap,
                conceal: ctx.conceal,
                show_thinking: ctx.show_thinking,
                child_summary,
            };
            cache.parts.insert(
                block.block_id().to_string(),
                render::block_lines(block, theme, cache.width, &opts),
            );
        }
        cache.dirty.clear();
    }

    fn header(&self, entry: &Entry, theme: &Theme, ctx: &RenderContext) -> Line<'static> {
        let mut line = render::header_line(entry.role(), entry.agent(), theme);
        if ctx.show_timestamps && entry.created_at() > 0 {
            line.spans.push(Span::styled(
                format!("  {}", relative_time(entry.created_at())),
                theme.dim,
            ));
        }
        line
    }

    fn layout(
        &mut self,
        visible_count: usize,
        error_blocks: &[Vec<Line<'static>>],
        signatures: &HashMap<usize, Vec<Line<'static>>>,
        marker_len: usize,
    ) -> Layout {
        let mut layout = Layout::default();
        self.line_offsets.clear();
        for (index, entry) in self.messages.iter().take(visible_count).enumerate() {
            let id = entry.id().to_string();
            if index > 0 {
                layout.push(BlockKey::Gap(id.clone()), 1);
            }
            self.line_offsets.push(layout.total());
            layout.push(BlockKey::Header(id.clone()), 1);
            if index + 1 == visible_count && is_awaiting_first_block(entry) {
                layout.push(BlockKey::Awaiting(id.clone()), 1);
            }
            for block in &entry.blocks {
                let len = self
                    .cache
                    .parts
                    .get(block.block_id())
                    .map(Vec::len)
                    .unwrap_or(0);
                layout.push(BlockKey::Part(block.block_id().to_string()), len);
            }
            layout.push(BlockKey::Error(id.clone()), error_blocks[index].len());
            if let Some(signature) = signatures.get(&index) {
                layout.push(BlockKey::Signature(id), signature.len());
            }
        }
        layout.push(BlockKey::Marker, marker_len);
        layout
    }

    fn reconcile(
        &mut self,
        layout: Layout,
        previous_top: usize,
        previous_total: usize,
        inner_height: usize,
    ) {
        let total = layout.total();
        self.content_total = total;
        if self.selection.is_none()
            && self.scroll > 0
            && previous_total > 0
            && total != previous_total
        {
            self.scroll = total.saturating_sub(previous_top + inner_height);
            self.unseen_below |= total > previous_total;
        }
        let previous_blocks = std::mem::replace(&mut self.blocks, layout.into_blocks());
        if let Some(active) = &mut self.selection {
            if active.remap(&previous_blocks, &self.blocks, total) {
                let top = selection::remap_row(&previous_blocks, &self.blocks, total, previous_top)
                    .unwrap_or(previous_top);
                self.scroll = total.saturating_sub(top + inner_height);
            } else {
                self.selection = None;
                if std::mem::take(&mut self.resume_follow) {
                    self.scroll = 0;
                }
            }
        }
    }

    pub fn viewport_lines(
        &mut self,
        width: u16,
        height: u16,
        theme: &Theme,
        ctx: &RenderContext,
    ) -> Vec<Line<'static>> {
        let inner_width = width.saturating_sub(2).max(1) as usize;
        let inner_height = height.saturating_sub(2) as usize;
        let previous_top = self.top_offset();
        let previous_total = self.content_total;
        self.last_height = inner_height;

        if self.cache.width != inner_width {
            if self.selection.is_some() {
                self.clear_selection();
            }
            self.cache.width = inner_width;
            self.cache.parts.clear();
            self.cache.dirty.clear();
        }
        self.refresh_cache(theme, ctx);

        let error_blocks: Vec<Vec<Line<'static>>> = self
            .messages
            .iter()
            .map(|entry| {
                render::error_lines(entry, theme, self.cache.width)
                    .into_iter()
                    .chain(render::policy_stop_lines(entry, theme, self.cache.width))
                    .chain(
                        self.trigger_notes(entry.id())
                            .iter()
                            .map(|note| note.line(theme)),
                    )
                    .collect()
            })
            .collect();
        let visible_count = match ctx.revert_message_id {
            Some(id) => self
                .messages
                .iter()
                .position(|entry| entry.id() == id)
                .unwrap_or(self.messages.len()),
            None => self.messages.len(),
        };
        let signatures = signatures(&self.messages, visible_count, theme);
        let marker = revert_marker(self.messages.len().saturating_sub(visible_count), theme);
        let layout = self.layout(visible_count, &error_blocks, &signatures, marker.len());
        self.reconcile(layout, previous_top, previous_total, inner_height);

        let total = self.content_total;
        if total == 0 {
            self.scroll = 0;
            return Vec::new();
        }
        if inner_height == 0 {
            return Vec::new();
        }
        self.scroll = self.scroll.min(total.saturating_sub(inner_height));
        if self.scroll == 0 {
            self.unseen_below = false;
        }
        let visible_start = total.saturating_sub(inner_height + self.scroll);
        let capture = self.selection.is_some() || self.pending_selection;
        let start = if capture { 0 } else { visible_start };
        let mut window = Window {
            start,
            end: if capture { total } else { start + inner_height },
            idx: 0,
            out: Vec::with_capacity(inner_height),
        };
        self.fill(
            &mut window,
            visible_count,
            &error_blocks,
            &signatures,
            theme,
            ctx,
        );
        window.push_all(&marker);
        self.finish(window.out, visible_start, inner_height, capture)
    }

    fn fill(
        &self,
        window: &mut Window,
        visible_count: usize,
        error_blocks: &[Vec<Line<'static>>],
        signatures: &HashMap<usize, Vec<Line<'static>>>,
        theme: &Theme,
        ctx: &RenderContext,
    ) {
        for (index, entry) in self.messages.iter().take(visible_count).enumerate() {
            if index > 0 && window.push(&Line::from("")) {
                return;
            }
            if window.push(&self.header(entry, theme, ctx)) {
                return;
            }
            if index + 1 == visible_count
                && is_awaiting_first_block(entry)
                && window.push(&render::awaiting_response_line(ctx.spinner, theme))
            {
                return;
            }
            for block in &entry.blocks {
                let lines = self
                    .cache
                    .parts
                    .get(block.block_id())
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                if window.push_all(lines) {
                    return;
                }
            }
            if window.push_all(&error_blocks[index]) {
                return;
            }
            if let Some(signature) = signatures.get(&index)
                && window.push_all(signature)
            {
                return;
            }
        }
    }

    fn finish(
        &mut self,
        out: Vec<Line<'static>>,
        visible_start: usize,
        inner_height: usize,
        capture: bool,
    ) -> Vec<Line<'static>> {
        if self.pending_selection {
            self.pending_selection = false;
            let visible_end = (visible_start + inner_height).min(out.len());
            if visible_end > visible_start {
                self.selection = Some(Selection::linewise(visible_end - 1));
            }
        }
        match &mut self.selection {
            Some(active) => {
                active.lines = out;
                active.viewport(visible_start, inner_height)
            }
            None if capture => out
                .into_iter()
                .skip(visible_start)
                .take(inner_height)
                .collect(),
            None => out,
        }
    }
}
