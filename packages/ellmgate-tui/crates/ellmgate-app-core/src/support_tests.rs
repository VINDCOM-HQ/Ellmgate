use ellmgate_engine_api::ModelRef;
use ellmgate_engine_api::block::{MessageBlock, TextBlock};
use ellmgate_engine_api::message::{
    PromptMessage, PromptRole, ReplyMessage, ReplyRole, SessionMessage, TurnError, WorkingDirectory,
};
use ellmgate_engine_api::session::AgentSession;
use ellmgate_engine_api::{EngineEvent, EventFrame};

pub fn text_block(id: &str, message_id: &str, session_id: &str, text: &str) -> MessageBlock {
    MessageBlock::Text(TextBlock {
        id: id.to_string(),
        session_id: session_id.to_string(),
        message_id: message_id.to_string(),
        order: 1,
        text: text.to_string(),
        synthetic: None,
        ignored: None,
        started_at: None,
        ended_at: None,
    })
}

pub fn block_json(json: &str) -> serde_json::Result<MessageBlock> {
    MessageBlock::from_value(serde_json::from_str(json)?)
}

pub fn user(id: &str, session_id: &str, order: u64, text: &str) -> SessionMessage {
    SessionMessage::User(Box::new(PromptMessage {
        id: id.to_string(),
        role: PromptRole::User,
        session_id: session_id.to_string(),
        order,
        created_at: ellmgate_engine_api::Timestamp::from_millis(0),
        agent: String::new(),
        model: ModelRef {
            provider_id: String::new(),
            model_id: String::new(),
        },
        system_prompt: None,
        variant: None,
        summary: None,
        blocks: Some(vec![text_block(
            &format!("{id}-text"),
            id,
            session_id,
            text,
        )]),
    }))
}

pub struct ReplyBuilder {
    reply: ReplyMessage,
    blocks: Vec<MessageBlock>,
}

pub fn reply(id: &str, session_id: &str, order: u64) -> ReplyBuilder {
    ReplyBuilder {
        reply: ReplyMessage {
            id: id.to_string(),
            role: ReplyRole::Assistant,
            session_id: session_id.to_string(),
            order,
            created_at: ellmgate_engine_api::Timestamp::from_millis(0),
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
        },
        blocks: Vec::new(),
    }
}

impl ReplyBuilder {
    pub fn text(self, block_id: &str, text: &str) -> Self {
        let block = text_block(block_id, &self.reply.id, &self.reply.session_id, text);
        let mut blocks = self.blocks;
        blocks.push(block);
        Self { blocks, ..self }
    }

    pub fn error(self, code: &str, message: &str) -> Self {
        Self {
            reply: ReplyMessage {
                error: Some(TurnError {
                    code: ellmgate_engine_api::message::TurnErrorCode::parse(code)
                        .unwrap_or(ellmgate_engine_api::message::TurnErrorCode::TurnFailed),
                    message: message.to_string(),
                    retryable: None,
                    details: None,
                }),
                ..self.reply
            },
            ..self
        }
    }

    pub fn build(self) -> SessionMessage {
        SessionMessage::Assistant(Box::new(ReplyMessage {
            blocks: Some(self.blocks),
            ..self.reply
        }))
    }
}

pub fn session(id: &str) -> AgentSession {
    AgentSession {
        id: id.to_string(),
        workspace_id: String::from("w"),
        workspace_path: String::from("/w"),
        parent_id: None,
        slug: String::from("s"),
        title: String::from("T"),
        engine_version: String::from("0.1.0"),
        created_at: ellmgate_engine_api::Timestamp::from_millis(1),
        updated_at: ellmgate_engine_api::Timestamp::from_millis(2),
        archived_at: None,
        compacting_since: None,
        change_summary: None,
        tool_rules: None,
        rewind: None,
        policy_hold: None,
        usage: None,
    }
}

pub fn event(name: &str, data: serde_json::Value) -> EngineEvent {
    EventFrame {
        event: name.to_string(),
        workspace: None,
        data,
    }
    .decode()
    .unwrap_or_else(|error| panic!("{name} did not decode: {error}"))
    .unwrap_or_else(|| panic!("{name} is not a known event"))
}

pub fn frame(json: &str) -> EngineEvent {
    let frame: EventFrame = serde_json::from_str(json).expect("event frame");
    let name = frame.event.clone();
    frame
        .decode()
        .unwrap_or_else(|error| panic!("{name} did not decode: {error}"))
        .unwrap_or_else(|| panic!("{name} is not a known event"))
}

pub fn mcp_inventory(value: &serde_json::Value) -> crate::mcp::McpInventory {
    let inventory: ellmgate_engine_api::mcp::McpInventory =
        serde_json::from_value(value.clone()).expect("v1 inventory");
    crate::mcp::McpInventory::from_engine(&inventory)
}
