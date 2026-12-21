use std::collections::{HashMap, HashSet};

use ellmgate_engine_api::block::MessageBlock;
use ellmgate_engine_api::message::{ReplyMessage, ReplyRole, SessionMessage, WorkingDirectory};
use ellmgate_engine_api::tool_metadata::ToolMetadata;
use ratatui::text::Line;

use crate::message_view::{BlockView, Entry, ToolView, entries};

mod export;
mod mouse;
mod selection;
#[cfg(test)]
mod selection_tests;
#[cfg(test)]
mod transcript_tests;
mod triggers;
#[cfg(test)]
mod triggers_tests;
mod viewport;
use selection::{Block, Selection};
use triggers::{PlacedRun, TriggerBook};
pub use viewport::RenderContext;

fn relative_time(created_ms: u64) -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0);
    let delta = now.saturating_sub(created_ms) / 1000;
    if delta < 5 {
        String::from("just now")
    } else if delta < 60 {
        format!("{delta}s ago")
    } else if delta < 3600 {
        format!("{}m ago", delta / 60)
    } else if delta < 86_400 {
        format!("{}h ago", delta / 3600)
    } else {
        format!("{}d ago", delta / 86_400)
    }
}

fn is_awaiting_first_block(entry: &Entry) -> bool {
    entry.is_assistant() && entry.blocks.is_empty() && entry.completed_at().is_none()
}

fn placeholder_reply(block: &MessageBlock, order: u64) -> Entry {
    Entry::new(SessionMessage::Assistant(Box::new(ReplyMessage {
        id: block.message_id().to_string(),
        role: ReplyRole::Assistant,
        session_id: block.session_id().to_string(),
        order,
        created_at: ellmgate_engine_api::Timestamp::default(),
        completed_at: None,
        parent_id: String::new(),
        provider_id: String::new(),
        model_id: String::new(),
        mode: String::new(),
        agent: String::new(),
        working_directory: WorkingDirectory {
            cwd: String::new(),
            root: String::new(),
        },
        is_summary: None,
        cost: 0.0,
        usage: Default::default(),
        variant: None,
        finish_reason: None,
        error: None,
        blocks: None,
    })))
}

pub struct Transcript {
    pub session_id: String,
    pub messages: Vec<Entry>,
    pub scroll: usize,
    child_summaries: HashMap<String, String>,
    triggers: TriggerBook,
    last_height: usize,
    line_offsets: Vec<usize>,
    content_total: usize,
    nav_index: usize,
    cache: RenderCache,
    pending_selection: bool,
    selection: Option<Selection>,
    resume_follow: bool,
    unseen_below: bool,
    blocks: Vec<Block>,
    viewport_area: ratatui::layout::Rect,
    jump_button: ratatui::layout::Rect,
}

#[derive(Default)]
struct RenderCache {
    width: usize,
    parts: HashMap<String, Vec<Line<'static>>>,
    dirty: HashSet<String>,
}

impl Transcript {
    pub fn new(session_id: String, messages: Vec<SessionMessage>) -> Self {
        Self {
            session_id,
            messages: entries(messages),
            scroll: 0,
            child_summaries: HashMap::new(),
            triggers: TriggerBook::default(),
            last_height: 0,
            line_offsets: Vec::new(),
            content_total: 0,
            nav_index: usize::MAX,
            cache: RenderCache::default(),
            pending_selection: false,
            selection: None,
            resume_follow: false,
            unseen_below: false,
            blocks: Vec::new(),
            viewport_area: ratatui::layout::Rect::default(),
            jump_button: ratatui::layout::Rect::default(),
        }
    }

    pub fn request_selection_mode(&mut self) {
        if self.selection.as_ref().is_some_and(Selection::is_linewise) {
            return;
        }
        if self.selection.is_none() && !self.pending_selection {
            self.resume_follow = self.at_bottom();
        }
        self.selection = None;
        self.pending_selection = true;
    }

    pub fn selection_active(&self) -> bool {
        self.selection.is_some()
    }

    pub fn exit_selection_mode(&mut self) {
        self.clear_selection();
    }

    fn clear_selection(&mut self) {
        self.selection = None;
        self.pending_selection = false;
        if std::mem::take(&mut self.resume_follow) {
            self.scroll = 0;
        }
    }

    fn at_bottom(&self) -> bool {
        self.top_offset() + self.last_height >= self.content_total
    }

    fn note_user_scroll(&mut self) {
        if self.selection.is_some() || self.pending_selection {
            self.resume_follow = self.at_bottom();
        }
    }

    pub fn selection_move(&mut self, delta: isize) {
        let Some(selection) = &mut self.selection else {
            return;
        };
        selection.move_cursor(delta);
        let row = selection.cursor.0;
        let top = self.top_offset();
        let top = if row < top {
            row
        } else {
            top.max(row.saturating_sub(self.last_height.saturating_sub(1)))
        };
        self.scroll = self.content_total.saturating_sub(top + self.last_height);
        self.note_user_scroll();
    }

    pub fn selection_move_to_top(&mut self) {
        self.selection_move(isize::MIN);
    }

    pub fn selection_move_to_bottom(&mut self) {
        self.selection_move(isize::MAX);
    }

    pub fn selection_range(&self) -> Option<(usize, usize)> {
        self.selection.as_ref().map(Selection::rows)
    }

    pub fn selected_text(&self) -> Option<String> {
        self.selection.as_ref()?.text()
    }

    fn tools(&self) -> impl DoubleEndedIterator<Item = &ellmgate_engine_api::block::ToolCallBlock> {
        self.messages
            .iter()
            .flat_map(|entry| entry.blocks.iter())
            .filter_map(BlockView::tool)
    }

    pub fn task_child_sessions(&self) -> Vec<String> {
        let mut children: Vec<String> = Vec::new();
        for child in self.tools().filter_map(ToolView::task_child_session) {
            if !children.iter().any(|existing| existing == child) {
                children.push(child.to_string());
            }
        }
        children
    }

    pub fn child_summary(&self, child_session: &str) -> Option<&str> {
        self.child_summaries.get(child_session).map(String::as_str)
    }

    pub fn load_trigger_history(&mut self, results: Vec<ellmgate_client::ListedTriggerResult>) {
        let history: Vec<PlacedRun> = results
            .into_iter()
            .map(|result| PlacedRun {
                anchor: self.trigger_anchor(&result),
                ran: result.ran,
            })
            .collect();
        self.triggers.load_history(history, &self.session_id);
    }

    fn trigger_anchor(&self, result: &ellmgate_client::ListedTriggerResult) -> Option<String> {
        let named = result
            .message_id
            .as_deref()
            .filter(|id| self.messages.iter().any(|entry| entry.id() == *id));
        let before = || {
            let created = result.created_at?.as_millis();
            self.messages
                .iter()
                .filter(|entry| entry.created_at() <= created)
                .max_by_key(|entry| entry.created_at())
                .map(Entry::id)
        };
        named.or_else(before).map(str::to_string)
    }

    pub fn add_trigger(
        &mut self,
        ran: &ellmgate_engine_api::harness::HarnessTriggerRanEvent,
    ) -> bool {
        let Some(anchor) = self.messages.last().map(|entry| entry.id().to_string()) else {
            return false;
        };
        let placed = PlacedRun {
            anchor: Some(anchor),
            ran: ran.clone(),
        };
        self.triggers.add_live(placed, &self.session_id);
        true
    }

    pub fn carry_live_triggers(&mut self, previous: &Transcript) {
        if previous.session_id != self.session_id {
            return;
        }
        let latest = self.messages.last().map(|entry| entry.id().to_string());
        let carried: Vec<PlacedRun> = previous
            .triggers
            .live()
            .iter()
            .map(|live| PlacedRun {
                anchor: live
                    .anchor
                    .clone()
                    .filter(|anchor| self.messages.iter().any(|entry| entry.id() == anchor))
                    .or_else(|| latest.clone()),
                ran: live.ran.clone(),
            })
            .collect();
        self.triggers.carry_live(carried, &self.session_id);
    }

    pub fn trigger_notes(&self, message_id: &str) -> &[crate::harness::trigger::TriggerNote] {
        self.triggers.notes(message_id)
    }

    pub fn set_child_summary(&mut self, child_session: &str, summary: String) {
        self.child_summaries
            .insert(child_session.to_string(), summary);
        let dirty: Vec<String> = self
            .tools()
            .filter(|tool| tool.task_child_session() == Some(child_session))
            .map(|tool| tool.id.clone())
            .collect();
        self.cache.dirty.extend(dirty);
    }

    fn next_order(&self) -> u64 {
        self.messages
            .iter()
            .map(Entry::order)
            .max()
            .map_or(0, |order| order.saturating_add(1))
    }

    fn sort_messages(&mut self) {
        self.messages.sort_by_key(Entry::order);
    }

    pub fn upsert_block(&mut self, block: MessageBlock) {
        if block.session_id() != self.session_id {
            return;
        }
        self.cache.dirty.insert(block.block_id().to_string());
        if let Some(entry) = self
            .messages
            .iter_mut()
            .find(|entry| entry.id() == block.message_id())
        {
            entry.upsert_block(block);
            return;
        }
        let mut entry = placeholder_reply(&block, self.next_order());
        entry.upsert_block(block);
        self.messages.push(entry);
    }

    pub fn remove_block(&mut self, message_id: &str, block_id: &str) {
        self.cache.parts.remove(block_id);
        if let Some(entry) = self
            .messages
            .iter_mut()
            .find(|entry| entry.id() == message_id)
        {
            entry.remove_block(block_id);
        }
    }

    pub fn upsert_message(&mut self, message: SessionMessage) {
        let incoming = Entry::new(message);
        if incoming.session_id() != self.session_id {
            return;
        }
        let existing = self
            .messages
            .iter()
            .position(|entry| entry.id() == incoming.id());
        tracing::info!(
            message_id = %incoming.id(),
            role = %incoming.role(),
            is_new = existing.is_none(),
            output_tokens = incoming.output_tokens(),
            "transcript: message upserted"
        );
        match existing {
            Some(index) => {
                let Entry { message, blocks } = incoming;
                let mut merged = Entry {
                    message,
                    blocks: std::mem::take(&mut self.messages[index].blocks),
                };
                for block in blocks {
                    self.cache.dirty.insert(block.block_id().to_string());
                    merged.upsert_block(block);
                }
                self.messages[index] = merged;
            }
            None => self.messages.push(incoming),
        }
        self.sort_messages();
    }

    pub fn remove_message(&mut self, message_id: &str) {
        self.messages.retain(|entry| entry.id() != message_id);
    }

    pub fn content_total(&self) -> usize {
        self.content_total
    }

    pub fn viewport_height(&self) -> usize {
        self.last_height
    }

    pub fn top_offset(&self) -> usize {
        self.content_total
            .saturating_sub(self.last_height.saturating_add(self.scroll))
    }

    pub fn scroll_up(&mut self, lines: usize) {
        self.scroll = self.scroll.saturating_add(lines);
        self.note_user_scroll();
    }

    pub fn scroll_down(&mut self, lines: usize) {
        self.scroll = self.scroll.saturating_sub(lines);
        self.note_user_scroll();
    }

    pub fn scroll_to_bottom(&mut self) {
        self.scroll = 0;
        self.unseen_below = false;
    }

    pub fn is_scrolled_up(&self) -> bool {
        self.scroll > 0
    }

    pub fn has_unseen_below(&self) -> bool {
        self.unseen_below
    }

    pub fn scroll_to_top(&mut self) {
        self.scroll = usize::MAX;
    }

    pub fn scroll_to_message(&mut self, message_id: &str) {
        if let Some(index) = self
            .messages
            .iter()
            .position(|entry| entry.id() == message_id)
            && let Some(&offset) = self.line_offsets.get(index)
        {
            self.scroll = self.content_total.saturating_sub(offset + self.last_height);
        }
    }

    pub fn jump_to_last_user_message(&mut self) -> bool {
        let Some(id) = self
            .messages
            .iter()
            .rev()
            .find(|entry| entry.is_user())
            .map(|entry| entry.id().to_string())
        else {
            return false;
        };
        self.scroll_to_message(&id);
        true
    }

    pub fn step_message(&mut self, delta: i32) {
        if self.messages.is_empty() {
            return;
        }
        let last = self.messages.len() as i32 - 1;
        let base = self.nav_index.min(last as usize) as i32;
        let target = (base + delta).clamp(0, last) as usize;
        self.nav_index = target;
        let id = self.messages[target].id().to_string();
        self.scroll_to_message(&id);
    }

    pub fn latest_todos(&self) -> Vec<(String, String)> {
        let Some(todos) = self
            .tools()
            .rev()
            .filter(|tool| tool.tool_name == "todowrite" && tool.status_name() == "succeeded")
            .find_map(|tool| tool.input().get("todos")?.as_array().cloned())
        else {
            return Vec::new();
        };
        todos
            .iter()
            .map(|todo| {
                let field = |name: &str| {
                    todo.get(name)
                        .and_then(|value| value.as_str())
                        .unwrap_or("")
                        .to_string()
                };
                (field("content"), field("status"))
            })
            .collect()
    }

    pub fn recent_tools(&self, limit: usize) -> Vec<(String, String)> {
        self.tools()
            .rev()
            .take(limit)
            .map(|tool| (tool.tool_name.clone(), tool.status_name().to_string()))
            .collect()
    }

    pub fn has_running_tool(&self) -> bool {
        self.tools().any(ToolView::is_active)
    }

    pub fn total_cost(&self) -> f64 {
        self.messages.iter().map(Entry::cost).sum()
    }

    pub fn total_output_tokens(&self) -> u64 {
        self.messages.iter().map(Entry::output_tokens).sum()
    }

    pub fn agent(&self) -> Option<&str> {
        self.messages.iter().rev().find_map(Entry::agent)
    }

    pub fn context_used(&self) -> Option<u64> {
        self.context_used_source().map(|(_, used)| used)
    }

    pub fn context_used_source(&self) -> Option<(String, u64)> {
        self.messages
            .iter()
            .filter_map(|entry| {
                entry
                    .context_tokens()
                    .map(|used| (entry.created_at(), entry.id().to_string(), used))
            })
            .max_by_key(|(created, _, _)| *created)
            .map(|(_, id, used)| (id, used))
    }

    pub fn current_cwd(&self) -> Option<&str> {
        self.messages
            .iter()
            .flat_map(|entry| {
                let message_candidate = entry.cwd().map(|cwd| (entry.created_at(), cwd));
                let created = entry.created_at();
                let tool_candidates = entry
                    .blocks
                    .iter()
                    .filter_map(BlockView::tool)
                    .filter(|tool| tool.tool_name == "bash")
                    .filter_map(move |tool| {
                        let ToolMetadata::Shell(shell) = tool.metadata()? else {
                            return None;
                        };
                        let cwd = shell.cwd.as_str();
                        (!cwd.is_empty()).then(|| (tool.finished_at().unwrap_or(created), cwd))
                    });
                message_candidate.into_iter().chain(tool_candidates)
            })
            .max_by_key(|(timestamp, _)| *timestamp)
            .map(|(_, cwd)| cwd)
    }

    pub fn last_assistant_text(&self) -> Option<String> {
        self.messages
            .iter()
            .rev()
            .filter(|entry| entry.is_assistant())
            .map(Entry::text)
            .find(|text| !text.is_empty())
    }

    pub fn clear_cache(&mut self) {
        self.cache.parts.clear();
        self.cache.dirty.clear();
    }

    #[cfg(test)]
    pub(crate) fn is_part_cached(&self, block_id: &str) -> bool {
        self.cache.parts.contains_key(block_id)
    }
}
