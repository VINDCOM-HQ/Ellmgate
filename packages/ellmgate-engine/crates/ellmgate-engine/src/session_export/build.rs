use ellmgate_engine_api::Timestamp;
use serde_json::Value;

use super::bundle::{
    self, Bundle, Canonical, FORMAT, MAX_DIFF_PATCH_BYTES, MAX_ID_UNITS, MAX_MESSAGES,
    MAX_MIME_UNITS, MAX_MODEL_UNITS, MAX_MODELS, MAX_PARTS, MAX_TEXT_BYTES, MAX_TITLE_UNITS,
    MAX_TOOL_INPUT_BYTES, MAX_TOOL_OUTPUT_BYTES, Message, PRODUCER_KIND, Part, Producer, Redaction,
    Role, Session, Surface, ToolStatus, VERSION,
};
use super::policy::{Policy, ToolOutputMode};
use super::sanitise::{
    PathContext, RedactionTally, SCANNER, SCANNER_VERSION, strip_control, truncate_bytes,
    truncate_units,
};

const UNTITLED: &str = "Untitled session";
const FALLBACK_MIME: &str = "application/octet-stream";
const FALLBACK_VERSION: &str = "0.0.0";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum BuildError {
    InvalidTag,
    TooManyMessages { limit: usize },
    TooManyParts { limit: usize },
    OverCap { bytes: usize, limit: usize },
    Unencodable(String),
}

pub(crate) struct BuildInput<'a> {
    pub session: &'a Value,
    pub messages: &'a [Value],
    pub policy: &'a Policy,
    pub surface: Surface,
    pub tag: Option<String>,
    pub engine_version: &'a str,
    pub now_ms: u64,
    pub paths: &'a PathContext,
}

#[derive(Debug)]
pub(crate) struct Built {
    pub bundle: Bundle,
    pub canonical: Canonical,
    pub redaction_total: u64,
    pub truncated_tool_outputs: u64,
    pub omitted_attachments: u64,
}

struct Builder<'a> {
    policy: &'a Policy,
    paths: &'a PathContext,
    tally: RedactionTally,
    truncated_tool_outputs: u64,
    omitted_attachments: u64,
}

fn str_field<'v>(value: &'v Value, key: &str) -> &'v str {
    value.get(key).and_then(Value::as_str).unwrap_or("")
}

fn millis(value: Option<&Value>) -> u64 {
    value
        .and_then(|raw| {
            raw.as_u64()
                .or_else(|| raw.as_f64().filter(|f| *f >= 0.0).map(|f| f as u64))
        })
        .unwrap_or(0)
}

fn engine_version(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '+' | '-'))
        .take(64)
        .collect();
    if cleaned.is_empty() {
        String::from(FALLBACK_VERSION)
    } else {
        cleaned
    }
}

fn tool_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| if bundle::is_tool_name_char(c) { c } else { '_' })
        .take(128)
        .collect();
    if cleaned.is_empty() {
        String::from("unknown")
    } else {
        cleaned
    }
}

fn tool_status(raw: &str) -> Option<ToolStatus> {
    match raw {
        "pending" => Some(ToolStatus::Pending),
        "running" => Some(ToolStatus::Running),
        "completed" => Some(ToolStatus::Completed),
        "error" => Some(ToolStatus::Error),
        _ => None,
    }
}

fn bounded_or(value: &str, max: usize, fallback: &str) -> String {
    let cut = truncate_units(value, max);
    if cut.is_empty() {
        fallback.to_string()
    } else {
        cut
    }
}

fn basename(path: &str) -> String {
    path.rsplit(['/', '\\']).next().unwrap_or("").to_string()
}

fn message_model(info: &Value) -> Option<String> {
    let provider = str_field(info, "providerId");
    let model = str_field(info, "modelId");
    let joined = match (provider.is_empty(), model.is_empty()) {
        (_, true) => return None,
        (true, false) => model.to_string(),
        (false, false) => format!("{provider}/{model}"),
    };
    Some(truncate_units(&joined, MAX_MODEL_UNITS)).filter(|value| !value.is_empty())
}

impl Builder<'_> {
    fn clean(&mut self, text: &str) -> String {
        let normalised = self.paths.normalise_text(text);
        self.tally.redact(&normalised)
    }

    fn text_part(&mut self, part: &Value, reasoning: bool) -> Option<Part> {
        let flagged = |key: &str| part.get(key).and_then(Value::as_bool).unwrap_or(false);
        if flagged("synthetic") || flagged("ignored") {
            return None;
        }
        let raw = str_field(part, "text");
        if raw.is_empty() {
            return None;
        }
        let (text, _) = truncate_bytes(&self.clean(raw), MAX_TEXT_BYTES);
        Some(if reasoning {
            Part::Reasoning { text }
        } else {
            Part::Text { text }
        })
    }

    fn tool_output(&mut self, state: &Value, status: ToolStatus) -> (String, bool) {
        let raw = match status {
            ToolStatus::Completed => str_field(state, "output"),
            ToolStatus::Error => str_field(state, "error"),
            ToolStatus::Pending | ToolStatus::Running => "",
        };
        if self.policy.tool_output == ToolOutputMode::None {
            let dropped = !raw.is_empty();
            self.truncated_tool_outputs += u64::from(dropped);
            return (String::new(), dropped);
        }
        let (output, truncated) = truncate_bytes(&self.clean(raw), MAX_TOOL_OUTPUT_BYTES);
        self.truncated_tool_outputs += u64::from(truncated);
        (output, truncated)
    }

    fn diff_part(&mut self, state: &Value) -> Option<Part> {
        let metadata: crate::tools::ToolMetadata =
            serde_json::from_value(state.get("metadata")?.clone()).ok()?;
        let (file_path, patch_raw) = metadata.file_diff()?;
        if patch_raw.is_empty() {
            return None;
        }
        let path = self
            .paths
            .relative_path(file_path)
            .filter(|path| bundle::is_relative_safe_path(path))?;
        let (patch, _) = truncate_bytes(&self.clean(patch_raw), MAX_DIFF_PATCH_BYTES);
        Some(Part::Diff { path, patch })
    }

    fn tool_parts(&mut self, part: &Value) -> Vec<Part> {
        let state = part.get("state").cloned().unwrap_or(Value::Null);
        let Some(status) = tool_status(str_field(&state, "status")) else {
            return Vec::new();
        };
        let input_raw = state
            .get("input")
            .filter(|input| !input.is_null())
            .map(|input| serde_json::to_string(input).unwrap_or_default())
            .unwrap_or_default();
        let (input, _) = truncate_bytes(&self.clean(&input_raw), MAX_TOOL_INPUT_BYTES);
        let (output, output_truncated) = self.tool_output(&state, status);
        let call_id = bounded_or(
            str_field(part, "callId"),
            MAX_ID_UNITS,
            &bounded_or(str_field(part, "id"), MAX_ID_UNITS, "call"),
        );
        let tool = Part::Tool {
            call_id,
            name: tool_name(str_field(part, "tool")),
            status,
            input,
            output,
            output_truncated,
        };
        let diff = match status {
            ToolStatus::Completed => self.diff_part(&state),
            _ => None,
        };
        std::iter::once(tool).chain(diff).collect()
    }

    fn attachment(&mut self, part: &Value) -> Part {
        self.omitted_attachments += 1;
        let filename = truncate_units(
            &strip_control(&basename(str_field(part, "filename"))),
            MAX_MIME_UNITS,
        );
        Part::AttachmentOmitted {
            mime: bounded_or(
                &strip_control(str_field(part, "mime")),
                MAX_MIME_UNITS,
                FALLBACK_MIME,
            ),
            filename: Some(filename).filter(|name| !name.is_empty()),
            bytes: None,
        }
    }

    fn parts(&mut self, raw_parts: &[Value]) -> Vec<Part> {
        let mut out = Vec::new();
        for part in raw_parts {
            match str_field(part, "type") {
                "text" => out.extend(self.text_part(part, false)),
                "reasoning" if self.policy.include_reasoning => {
                    out.extend(self.text_part(part, true))
                }
                "tool" => out.extend(self.tool_parts(part)),
                "file" => out.push(self.attachment(part)),
                _ => {}
            }
        }
        out
    }

    fn message(&mut self, raw: &Value) -> Option<Message> {
        let info = raw.get("info")?;
        let role = match str_field(info, "role") {
            "user" => Role::User,
            "assistant" => Role::Assistant,
            _ => return None,
        };
        let id = truncate_units(str_field(info, "id"), MAX_ID_UNITS);
        if id.is_empty() {
            return None;
        }
        let raw_parts = raw
            .get("parts")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let parts = self.parts(&raw_parts);
        if parts.is_empty() {
            return None;
        }
        Some(Message {
            id,
            role,
            created_at: Timestamp::from_millis(millis(
                info.get("time").and_then(|time| time.get("created")),
            )),
            model: match role {
                Role::Assistant => message_model(info),
                Role::User => None,
            },
            parts,
        })
    }

    fn title(&mut self, session: &Value) -> String {
        let cleaned = strip_control(&self.clean(str_field(session, "title")));
        bounded_or(&cleaned, MAX_TITLE_UNITS, UNTITLED)
    }
}

fn distinct_models(messages: &[Message]) -> Vec<String> {
    let mut models: Vec<String> = Vec::new();
    for model in messages.iter().filter_map(|message| message.model.as_ref()) {
        if models.len() >= MAX_MODELS {
            break;
        }
        if !models.contains(model) {
            models.push(model.clone());
        }
    }
    models
}

pub(crate) fn build(input: BuildInput<'_>) -> Result<Built, BuildError> {
    if let Some(tag) = &input.tag
        && !bundle::is_valid_tag(tag)
    {
        return Err(BuildError::InvalidTag);
    }
    let mut builder = Builder {
        policy: input.policy,
        paths: input.paths,
        tally: RedactionTally::default(),
        truncated_tool_outputs: 0,
        omitted_attachments: 0,
    };
    let title = builder.title(input.session);
    let messages: Vec<Message> = input
        .messages
        .iter()
        .filter_map(|raw| builder.message(raw))
        .collect();
    if messages.len() > MAX_MESSAGES {
        return Err(BuildError::TooManyMessages {
            limit: MAX_MESSAGES,
        });
    }
    let time = input.session.get("time");
    let created_at = millis(time.and_then(|value| value.get("created")));
    let updated_at = millis(time.and_then(|value| value.get("updated"))).max(created_at);
    let stats = bundle::compute_stats(&messages, updated_at - created_at);
    if stats.parts > MAX_PARTS as u64 {
        return Err(BuildError::TooManyParts { limit: MAX_PARTS });
    }
    let bundle = Bundle {
        format: FORMAT.to_string(),
        version: VERSION,
        producer: Producer {
            kind: PRODUCER_KIND.to_string(),
            surface: input.surface,
            engine_version: engine_version(input.engine_version),
        },
        exported_at: Timestamp::from_millis(input.now_ms),
        tag: input.tag,
        session: Session {
            title,
            created_at: Timestamp::from_millis(created_at),
            updated_at: Timestamp::from_millis(updated_at),
            models: distinct_models(&messages),
        },
        stats,
        messages,
        redaction: Redaction {
            scanner: SCANNER.to_string(),
            version: SCANNER_VERSION.to_string(),
            counts: builder.tally.counts(),
        },
    };
    bundle::validate(&bundle).map_err(BuildError::Unencodable)?;
    let canonical = bundle::canonical(&bundle).map_err(BuildError::Unencodable)?;
    let cap = input.policy.bundle_cap();
    if canonical.text.len() > cap {
        return Err(BuildError::OverCap {
            bytes: canonical.text.len(),
            limit: cap,
        });
    }
    Ok(Built {
        redaction_total: builder.tally.total(),
        truncated_tool_outputs: builder.truncated_tool_outputs,
        omitted_attachments: builder.omitted_attachments,
        bundle,
        canonical,
    })
}
