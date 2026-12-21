use ellmgate_engine_api::JsonObject;
use ellmgate_engine_api::block::{
    FinishReason, MessageBlock, RefusalClass, RefusalSource, ToolCallBlock, ToolCallProgress,
    ToolFailure,
};
use ellmgate_engine_api::message::{SessionMessage, TurnError, TurnErrorCode};
use ellmgate_engine_api::tool_metadata::ToolMetadata;
use serde_json::Value;

pub const TASK_TOOL: &str = "task";

#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub message: SessionMessage,
    pub blocks: Vec<MessageBlock>,
}

impl Entry {
    pub fn new(message: SessionMessage) -> Self {
        let mut blocks = message.blocks().to_vec();
        blocks.sort_by_key(BlockView::order);
        Self {
            message: message.without_blocks(),
            blocks,
        }
    }

    pub fn id(&self) -> &str {
        self.message.id()
    }

    pub fn session_id(&self) -> &str {
        match &self.message {
            SessionMessage::User(message) => &message.session_id,
            SessionMessage::Assistant(message) => &message.session_id,
        }
    }

    pub fn order(&self) -> u64 {
        self.message.order()
    }

    pub fn is_user(&self) -> bool {
        matches!(self.message, SessionMessage::User(_))
    }

    pub fn is_assistant(&self) -> bool {
        matches!(self.message, SessionMessage::Assistant(_))
    }

    pub fn role(&self) -> &'static str {
        if self.is_user() { "user" } else { "assistant" }
    }

    pub fn agent(&self) -> Option<&str> {
        let agent = match &self.message {
            SessionMessage::User(message) => &message.agent,
            SessionMessage::Assistant(message) => &message.agent,
        };
        let agent = agent.trim();
        (!agent.is_empty() && !agent.chars().any(char::is_control)).then_some(agent)
    }

    pub fn created_at(&self) -> u64 {
        match &self.message {
            SessionMessage::User(message) => message.created_at.as_millis(),
            SessionMessage::Assistant(message) => message.created_at.as_millis(),
        }
    }

    pub fn completed_at(&self) -> Option<u64> {
        match &self.message {
            SessionMessage::User(_) => None,
            SessionMessage::Assistant(message) => message
                .completed_at
                .map(ellmgate_engine_api::Timestamp::as_millis),
        }
    }

    fn reply(&self) -> Option<&ellmgate_engine_api::message::ReplyMessage> {
        match &self.message {
            SessionMessage::Assistant(message) => Some(message),
            SessionMessage::User(_) => None,
        }
    }

    pub fn provider_id(&self) -> Option<&str> {
        self.reply()
            .map(|reply| reply.provider_id.as_str())
            .filter(|id| !id.is_empty())
    }

    pub fn model_id(&self) -> Option<&str> {
        self.reply()
            .map(|reply| reply.model_id.as_str())
            .filter(|id| !id.is_empty())
    }

    pub fn cost(&self) -> f64 {
        self.reply().map(|reply| reply.cost).unwrap_or(0.0)
    }

    pub fn output_tokens(&self) -> u64 {
        self.reply()
            .map(|reply| reply.usage.output_tokens)
            .unwrap_or(0)
    }

    pub fn context_tokens(&self) -> Option<u64> {
        let usage = &self.reply()?.usage;
        (usage.input_tokens > 0)
            .then(|| usage.input_tokens + usage.output_tokens + usage.reasoning_tokens)
    }

    pub fn cwd(&self) -> Option<&str> {
        self.reply()
            .map(|reply| reply.working_directory.cwd.as_str())
            .filter(|cwd| !cwd.is_empty())
    }

    pub fn error(&self) -> Option<&TurnError> {
        self.reply()?.error.as_ref()
    }

    pub fn error_message(&self) -> Option<String> {
        let error = self.error()?;
        (error.code != TurnErrorCode::Cancelled).then(|| error.message.clone())
    }

    pub fn finish_reason(&self) -> Option<FinishReason> {
        self.reply()?.finish_reason.or_else(|| {
            self.blocks.iter().rev().find_map(|block| match block {
                MessageBlock::StepFinished(step) => Some(step.finish_reason),
                _ => None,
            })
        })
    }

    pub fn policy_stop(&self) -> Option<(FinishReason, Option<RefusalClass>)> {
        let reason = self.finish_reason().filter(|reason| {
            matches!(
                reason,
                FinishReason::PolicyBlocked | FinishReason::PolicyBlockLimit
            )
        })?;
        let class = self
            .blocks
            .iter()
            .rev()
            .filter_map(BlockView::tool)
            .filter(|tool| tool.refusal_source() == Some(RefusalSource::Organisation))
            .find_map(ToolView::refusal_class);
        Some((reason, class))
    }

    pub fn is_auth_error(&self) -> bool {
        self.error()
            .is_some_and(|error| error.code == TurnErrorCode::ProviderAuthFailed)
    }

    pub fn duration_seconds(&self) -> Option<f64> {
        let created = self.created_at();
        let completed = self.completed_at()?;
        (created > 0 && completed >= created).then(|| (completed - created) as f64 / 1000.0)
    }

    pub fn first_text(&self) -> Option<&str> {
        self.blocks.iter().find_map(BlockView::text)
    }

    pub fn text(&self) -> String {
        self.blocks
            .iter()
            .filter_map(BlockView::text)
            .collect::<Vec<_>>()
            .join("\n")
            .trim()
            .to_string()
    }

    pub fn upsert_block(&mut self, block: MessageBlock) {
        match self
            .blocks
            .iter()
            .position(|item| item.block_id() == block.block_id())
        {
            Some(index) => self.blocks[index] = block,
            None => {
                let at = self
                    .blocks
                    .iter()
                    .position(|item| item.order() > block.order())
                    .unwrap_or(self.blocks.len());
                self.blocks.insert(at, block);
            }
        }
    }

    pub fn remove_block(&mut self, block_id: &str) {
        self.blocks.retain(|block| block.block_id() != block_id);
    }
}

pub trait BlockView {
    fn block_id(&self) -> &str;
    fn message_id(&self) -> &str;
    fn session_id(&self) -> &str;
    fn order(&self) -> u64;
    fn tool(&self) -> Option<&ToolCallBlock>;
    fn text(&self) -> Option<&str>;
}

macro_rules! header {
    ($block:expr, $field:ident) => {
        match $block {
            MessageBlock::Text(block) => &block.$field,
            MessageBlock::Reasoning(block) => &block.$field,
            MessageBlock::Attachment(block) => &block.$field,
            MessageBlock::ToolCall(block) => &block.$field,
            MessageBlock::StepStarted(block) => &block.$field,
            MessageBlock::StepFinished(block) => &block.$field,
            MessageBlock::WorkspaceSnapshot(block) => &block.$field,
            MessageBlock::FileChanges(block) => &block.$field,
            MessageBlock::AgentMention(block) => &block.$field,
            MessageBlock::Delegation(block) => &block.$field,
            MessageBlock::RetryAttempt(block) => &block.$field,
            MessageBlock::ContextCompaction(block) => &block.$field,
            MessageBlock::Unsupported(block) => &block.$field,
        }
    };
}

impl BlockView for MessageBlock {
    fn block_id(&self) -> &str {
        header!(self, id)
    }

    fn message_id(&self) -> &str {
        header!(self, message_id)
    }

    fn session_id(&self) -> &str {
        header!(self, session_id)
    }

    fn order(&self) -> u64 {
        *header!(self, order)
    }

    fn tool(&self) -> Option<&ToolCallBlock> {
        match self {
            MessageBlock::ToolCall(block) => Some(block),
            _ => None,
        }
    }

    fn text(&self) -> Option<&str> {
        match self {
            MessageBlock::Text(block) if block.ignored != Some(true) => Some(&block.text),
            _ => None,
        }
    }
}

pub trait ToolView {
    fn status_name(&self) -> &'static str;
    fn is_active(&self) -> bool;
    fn input(&self) -> &JsonObject;
    fn metadata(&self) -> Option<&ToolMetadata>;
    fn title(&self) -> Option<&str>;
    fn output(&self) -> Option<&str>;
    fn error_message(&self) -> Option<&str>;
    fn failure(&self) -> Option<(ToolFailure, Option<&str>)>;
    fn refusal_source(&self) -> Option<RefusalSource>;
    fn refusal_class(&self) -> Option<RefusalClass>;
    fn finished_at(&self) -> Option<u64>;
    fn input_value(&self) -> Value;
    fn task_child_session(&self) -> Option<&str>;
}

impl ToolView for ToolCallBlock {
    fn status_name(&self) -> &'static str {
        match &self.progress {
            ToolCallProgress::Queued(_) => "queued",
            ToolCallProgress::Running(_) => "running",
            ToolCallProgress::Succeeded(_) => "succeeded",
            ToolCallProgress::Failed(_) => "failed",
        }
    }

    fn is_active(&self) -> bool {
        matches!(
            self.progress,
            ToolCallProgress::Queued(_) | ToolCallProgress::Running(_)
        )
    }

    fn input(&self) -> &JsonObject {
        match &self.progress {
            ToolCallProgress::Queued(state) => &state.input,
            ToolCallProgress::Running(state) => &state.input,
            ToolCallProgress::Succeeded(state) => &state.input,
            ToolCallProgress::Failed(state) => &state.input,
        }
    }

    fn metadata(&self) -> Option<&ToolMetadata> {
        match &self.progress {
            ToolCallProgress::Queued(_) | ToolCallProgress::Running(_) => None,
            ToolCallProgress::Succeeded(state) => state.metadata.as_ref(),
            ToolCallProgress::Failed(state) => state.metadata.as_ref(),
        }
    }

    fn title(&self) -> Option<&str> {
        let title = match &self.progress {
            ToolCallProgress::Running(state) => state.title.as_deref(),
            ToolCallProgress::Succeeded(state) => Some(state.title.as_str()),
            ToolCallProgress::Queued(_) | ToolCallProgress::Failed(_) => None,
        };
        title.filter(|title| !title.is_empty())
    }

    fn output(&self) -> Option<&str> {
        match &self.progress {
            ToolCallProgress::Succeeded(state) => Some(state.output.as_str()),
            _ => None,
        }
    }

    fn failure(&self) -> Option<(ToolFailure, Option<&str>)> {
        match &self.progress {
            ToolCallProgress::Failed(state) => Some((state.failure, state.feedback.as_deref())),
            _ => None,
        }
    }

    fn error_message(&self) -> Option<&str> {
        match &self.progress {
            ToolCallProgress::Failed(state) => Some(state.error_message.as_str()),
            _ => None,
        }
    }

    fn refusal_source(&self) -> Option<RefusalSource> {
        match &self.progress {
            ToolCallProgress::Failed(state) => state.refusal_source,
            _ => None,
        }
    }

    fn refusal_class(&self) -> Option<RefusalClass> {
        match &self.progress {
            ToolCallProgress::Failed(state) => state.refusal_class,
            _ => None,
        }
    }

    fn finished_at(&self) -> Option<u64> {
        match &self.progress {
            ToolCallProgress::Queued(_) => None,
            ToolCallProgress::Running(state) => Some(state.started_at.as_millis()),
            ToolCallProgress::Succeeded(state) => Some(state.ended_at.as_millis()),
            ToolCallProgress::Failed(state) => Some(state.ended_at.as_millis()),
        }
    }

    fn input_value(&self) -> Value {
        Value::Object(self.input().clone())
    }

    fn task_child_session(&self) -> Option<&str> {
        if self.tool_name != TASK_TOOL {
            return None;
        }
        self.metadata()?.child_session_id()
    }
}

pub fn latest_tool_call(entries: &[Entry]) -> Option<String> {
    entries
        .iter()
        .rev()
        .flat_map(|entry| entry.blocks.iter().rev())
        .filter_map(BlockView::tool)
        .find(|tool| !matches!(tool.progress, ToolCallProgress::Queued(_)))
        .map(|tool| {
            format!("{} {}", tool.tool_name, tool.title().unwrap_or_default())
                .trim()
                .to_string()
        })
}

pub fn entries(messages: Vec<SessionMessage>) -> Vec<Entry> {
    let mut entries: Vec<Entry> = messages.into_iter().map(Entry::new).collect();
    entries.sort_by_key(Entry::order);
    entries
}
