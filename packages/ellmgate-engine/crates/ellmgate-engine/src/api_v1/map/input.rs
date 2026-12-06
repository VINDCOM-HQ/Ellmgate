use ellmgate_engine_api::ModelRef;
use ellmgate_engine_api::block::{AttachmentOrigin, TextRange, TextSpan};
use ellmgate_engine_api::message::{
    AgentMentionBlockInput, AttachmentBlockInput, DelegationBlockInput, MessageBlockInput,
    SendMessageRequest, TextBlockInput,
};
use serde_json::{Map, Value, json};

pub(crate) fn insert_some(map: &mut Map<String, Value>, key: &str, value: Option<Value>) {
    if let Some(value) = value {
        map.insert(key.to_string(), value);
    }
}

pub(crate) fn model_record(model: &ModelRef) -> Value {
    json!({ "providerId": model.provider_id, "modelId": model.model_id })
}

pub(crate) fn span_record(span: &TextSpan) -> Value {
    json!({ "value": span.value, "start": span.start, "end": span.end })
}

fn range_record(range: &TextRange) -> Value {
    json!({
        "start": { "line": range.start.line, "character": range.start.character },
        "end": { "line": range.end.line, "character": range.end.character },
    })
}

pub(crate) fn origin_record(origin: &AttachmentOrigin) -> Value {
    match origin {
        AttachmentOrigin::File(file) => json!({
            "type": "file",
            "path": file.path,
            "text": span_record(&file.excerpt),
        }),
        AttachmentOrigin::Symbol(symbol) => json!({
            "type": "symbol",
            "path": symbol.path,
            "range": range_record(&symbol.range),
            "name": symbol.name,
            "kind": symbol.symbol_kind,
            "text": span_record(&symbol.excerpt),
        }),
        AttachmentOrigin::McpResource(resource) => json!({
            "type": "resource",
            "clientName": resource.server_name,
            "uri": resource.uri,
            "text": span_record(&resource.excerpt),
        }),
    }
}

fn text_part(input: &TextBlockInput) -> Map<String, Value> {
    let mut part = Map::new();
    part.insert("type".into(), json!("text"));
    part.insert("text".into(), json!(input.text));
    insert_some(&mut part, "synthetic", input.synthetic.map(Value::from));
    insert_some(&mut part, "ignored", input.ignored.map(Value::from));
    part
}

pub(crate) fn attachment_part(input: &AttachmentBlockInput) -> Map<String, Value> {
    let mut part = Map::new();
    part.insert("type".into(), json!("file"));
    part.insert("mime".into(), json!(input.media_type));
    part.insert("url".into(), json!(input.url));
    insert_some(
        &mut part,
        "filename",
        input.file_name.clone().map(Value::from),
    );
    insert_some(
        &mut part,
        "source",
        input.origin.as_ref().map(origin_record),
    );
    part
}

fn agent_part(input: &AgentMentionBlockInput) -> Map<String, Value> {
    let mut part = Map::new();
    part.insert("type".into(), json!("agent"));
    part.insert("name".into(), json!(input.agent_name));
    insert_some(&mut part, "source", input.mention.as_ref().map(span_record));
    part
}

fn delegation_part(input: &DelegationBlockInput) -> Map<String, Value> {
    let mut part = Map::new();
    part.insert("type".into(), json!("subtask"));
    part.insert("prompt".into(), json!(input.prompt));
    part.insert("description".into(), json!(input.description));
    part.insert("agent".into(), json!(input.agent_name));
    insert_some(&mut part, "model", input.model.as_ref().map(model_record));
    insert_some(
        &mut part,
        "command",
        input.command_name.clone().map(Value::from),
    );
    part
}

pub(crate) fn block_input(input: &MessageBlockInput) -> Value {
    let (id, mut part) = match input {
        MessageBlockInput::Text(text) => (text.id.clone(), text_part(text)),
        MessageBlockInput::Attachment(file) => (file.id.clone(), attachment_part(file)),
        MessageBlockInput::AgentMention(agent) => (agent.id.clone(), agent_part(agent)),
        MessageBlockInput::Delegation(task) => (task.id.clone(), delegation_part(task)),
    };
    insert_some(&mut part, "id", id.map(Value::from));
    Value::Object(part)
}

pub(crate) fn prompt_input(request: &SendMessageRequest) -> Value {
    let mut input = Map::new();
    insert_some(
        &mut input,
        "messageId",
        request.message_id.clone().map(Value::from),
    );
    insert_some(
        &mut input,
        "model",
        request.model.as_ref().map(model_record),
    );
    insert_some(&mut input, "agent", request.agent.clone().map(Value::from));
    insert_some(&mut input, "noReply", request.no_reply.map(Value::from));
    insert_some(
        &mut input,
        "system",
        request.system_prompt.clone().map(Value::from),
    );
    insert_some(
        &mut input,
        "variant",
        request.variant.clone().map(Value::from),
    );
    input.insert(
        "parts".into(),
        Value::Array(request.blocks.iter().map(block_input).collect()),
    );
    Value::Object(input)
}
