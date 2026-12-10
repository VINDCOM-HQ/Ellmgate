use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use base64::Engine as _;
use ellmgate_gateway_api::providers::{ChatProvider, ModelInputModality};
use serde_json::{Value, json};

use crate::AppState;
use crate::office_render_seam::{PageImages, PageRequest};
use crate::{clock, id_mint};

pub(crate) const DOCUMENTS_KEY: &str = "documents";
pub(crate) const PREVIEW_TOOL: &str = "office_preview";
const MAX_PREVIEW_PAGES: usize = 4;
const PREVIEW_WIDTH: u32 = 1000;
const PROVIDERS_PATH: &str = "/api/v1/providers";
const PROVIDERS_TIMEOUT: Duration = Duration::from_secs(5);
const SUPPORT_TTL: Duration = Duration::from_secs(300);

pub(crate) const SKIPPED_NO_IMAGES: &str = "Visual check skipped: this model does not accept images, so the agent checked the document's structure only. Choose a model that accepts images to have it check the page layout too.";
pub(crate) const SKIPPED_UNKNOWN: &str = "Visual check skipped: Ellmgate could not confirm that this model accepts images, so the agent checked the document's structure only.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ImageSupport {
    Accepts,
    Refuses,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Scope {
    pub directory: String,
    pub session_id: String,
    pub cwd: String,
    pub agent: String,
    pub provider_id: String,
    pub model_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Prepared {
    pub file: String,
    pub pages: PageImages,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Outcome {
    Nothing,
    Note(&'static str),
    Render(Prepared),
}

type SupportCache = HashMap<(String, String), (ImageSupport, Instant)>;

static SUPPORT: LazyLock<Mutex<SupportCache>> = LazyLock::new(|| Mutex::new(HashMap::new()));
static TOLD: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(|| Mutex::new(HashSet::new()));
static PENDING: LazyLock<Mutex<HashMap<String, Vec<Value>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub(crate) fn previews_enabled(config: &Value) -> bool {
    config
        .get(DOCUMENTS_KEY)
        .and_then(|documents| documents.get("pagePreviewsToModel"))
        .and_then(Value::as_bool)
        == Some(true)
}

pub(crate) fn preview_spec(tool: &str, input: &Value) -> Option<Value> {
    if tool != "office_write" {
        return None;
    }
    let spec = input.get("spec")?;
    let format = spec.get("format").and_then(Value::as_str)?;
    let mode = spec.get("mode").and_then(Value::as_str).unwrap_or("create");
    let flow = spec.get("content").is_some() || spec.get("paragraphs").is_some();
    (mode == "create" && matches!(format, "docx" | "pdf") && flow).then(|| spec.clone())
}

pub(crate) fn image_support(
    providers: &[ChatProvider],
    provider_id: &str,
    model_id: &str,
) -> ImageSupport {
    let declared = providers
        .iter()
        .find(|provider| provider.id == provider_id)
        .and_then(|provider| provider.models.get(model_id))
        .and_then(|model| model.input_modalities.as_ref());
    match declared {
        Some(modalities) if modalities.contains(&ModelInputModality::Image) => {
            ImageSupport::Accepts
        }
        Some(_) => ImageSupport::Refuses,
        None => ImageSupport::Unknown,
    }
}

fn read_image_support(provider_id: &str, model_id: &str) -> ImageSupport {
    let key = (provider_id.to_string(), model_id.to_string());
    if let Ok(cache) = SUPPORT.lock()
        && let Some((support, at)) = cache.get(&key)
        && at.elapsed() < SUPPORT_TTL
    {
        return *support;
    }
    let read = crate::gateway_read::GatewayRead {
        path: PROVIDERS_PATH,
        query: &[],
        timeout: PROVIDERS_TIMEOUT,
    };
    let support = crate::gateway_read::get_data::<Vec<ChatProvider>>(read)
        .map(|providers| image_support(&providers, provider_id, model_id))
        .unwrap_or(ImageSupport::Unknown);
    if let Ok(mut cache) = SUPPORT.lock() {
        cache.insert(key, (support, Instant::now()));
    }
    support
}

fn tell_once(session_id: &str, note: &'static str) -> Outcome {
    let fresh = TOLD
        .lock()
        .map(|mut told| told.insert(format!("{session_id}\u{1f}{note}")))
        .unwrap_or(false);
    if fresh {
        Outcome::Note(note)
    } else {
        Outcome::Nothing
    }
}

fn file_name(input: &Value) -> String {
    input
        .get("filePath")
        .and_then(Value::as_str)
        .map(|path| path.rsplit(['/', '\\']).next().unwrap_or(path).to_string())
        .unwrap_or_else(|| String::from("the document"))
}

fn audit(directory: &str, session_id: &str, outcome: &str, started: Instant) {
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::EnterpriseToolCallExecuted,
        json!({
            "sessionId": session_id,
            "toolName": PREVIEW_TOOL,
            "outcome": outcome,
            "latencyMs": u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
        }),
    );
}

pub(crate) fn prepare(scope: &Scope, tool: &str, input: &Value) -> Outcome {
    let Some(spec) = preview_spec(tool, input) else {
        return Outcome::Nothing;
    };
    if !previews_enabled(&crate::config_get::config_get_internal(&scope.directory)) {
        return Outcome::Nothing;
    }
    match read_image_support(&scope.provider_id, &scope.model_id) {
        ImageSupport::Accepts => {}
        ImageSupport::Refuses => return tell_once(&scope.session_id, SKIPPED_NO_IMAGES),
        ImageSupport::Unknown => return tell_once(&scope.session_id, SKIPPED_UNKNOWN),
    }
    let started = Instant::now();
    let assets = crate::tools::office_write::workspace_assets(&scope.cwd);
    let request = PageRequest {
        first: 1,
        count: MAX_PREVIEW_PAGES,
        max_width: PREVIEW_WIDTH,
    };
    match crate::office_render_seam::hooks().flow_pages(&spec, &assets, request) {
        None => Outcome::Nothing,
        Some(Ok(pages)) if !pages.images.is_empty() => {
            audit(&scope.directory, &scope.session_id, "success", started);
            Outcome::Render(Prepared {
                file: file_name(input),
                pages,
            })
        }
        Some(Ok(_)) => Outcome::Nothing,
        Some(Err(error)) => {
            tracing::warn!(error = %error, "page previews could not be rendered");
            audit(&scope.directory, &scope.session_id, "error", started);
            Outcome::Nothing
        }
    }
}

pub(crate) async fn after_tool(
    scope: &Scope,
    tool: &str,
    input: &Value,
    result: anyhow::Result<crate::tools::ToolResult>,
) -> (anyhow::Result<crate::tools::ToolResult>, Option<Prepared>) {
    let Ok(mut done) = result else {
        return (result, None);
    };
    if preview_spec(tool, input).is_none() {
        return (Ok(done), None);
    }
    let owned_scope = scope.clone();
    let owned_tool = tool.to_string();
    let owned_input = input.clone();
    let outcome =
        crate::blocking::spawn_blocking(move || prepare(&owned_scope, &owned_tool, &owned_input))
            .await
            .unwrap_or(Outcome::Nothing);
    match outcome {
        Outcome::Nothing => (Ok(done), None),
        Outcome::Note(note) => {
            done.output = format!("{}\n\n{note}", done.output);
            (Ok(done), None)
        }
        Outcome::Render(prepared) => {
            done.output = format!("{}\n\n{}", done.output, tool_note(&prepared));
            (Ok(done), Some(prepared))
        }
    }
}

pub(crate) fn tool_note(prepared: &Prepared) -> String {
    format!(
        "Page previews of {} (pages 1 to {} of {}) follow for a visual check.",
        prepared.file,
        prepared.pages.images.len(),
        prepared.pages.total
    )
}

pub(crate) fn message_text(prepared: &Prepared) -> String {
    format!(
        "Page previews of {}, pages 1 to {} of {}, laid out by Ellmgate's document renderer. A Word document can differ slightly in Word itself. Check them for layout problems such as overflowing tables, awkward page breaks, unreadable charts or missing content, and fix the file if you find any.",
        prepared.file,
        prepared.pages.images.len(),
        prepared.pages.total
    )
}

pub(crate) fn image_parts(images: &[Vec<u8>]) -> Vec<Value> {
    images
        .iter()
        .enumerate()
        .map(|(index, png)| {
            json!({
                "type": "file",
                "mime": "image/png",
                "filename": format!("page-{}.png", index + 1),
                "url": format!(
                    "data:image/png;base64,{}",
                    base64::engine::general_purpose::STANDARD.encode(png)
                ),
            })
        })
        .collect()
}

pub(crate) fn post(state: &AppState, scope: &Scope, prepared: &Prepared) {
    let message_id = id_mint::mint_string(id_mint::EidKind::Message);
    let message = json!({
        "id": message_id,
        "sessionId": scope.session_id,
        "role": "user",
        "time": { "created": clock::now_ms() },
        "agent": scope.agent,
        "model": { "providerId": scope.provider_id, "modelId": scope.model_id },
    });
    crate::session::update_message(state, &scope.directory, &message);
    let text = json!({
        "id": id_mint::mint_string(id_mint::EidKind::Block),
        "messageId": message_id,
        "sessionId": scope.session_id,
        "type": "text",
        "text": message_text(prepared),
        "synthetic": true,
    });
    crate::session::update_part(state, &scope.directory, &text, None);
    let parts: Vec<Value> = image_parts(&prepared.pages.images)
        .into_iter()
        .map(|mut part| {
            if let Value::Object(map) = &mut part {
                map.insert(
                    String::from("id"),
                    json!(id_mint::mint_string(id_mint::EidKind::Block)),
                );
                map.insert(String::from("messageId"), json!(message_id));
                map.insert(String::from("sessionId"), json!(scope.session_id));
            }
            part
        })
        .collect();
    for part in &parts {
        crate::session::update_part(state, &scope.directory, part, None);
    }
    if let Ok(mut pending) = PENDING.lock() {
        pending
            .entry(scope.session_id.clone())
            .or_default()
            .extend(parts);
    }
}

pub(crate) fn retired(parts: Vec<Value>) -> Vec<Value> {
    parts
        .into_iter()
        .map(|mut part| {
            if let Value::Object(map) = &mut part {
                map.insert(String::from("ignored"), json!(true));
            }
            part
        })
        .collect()
}

pub(crate) fn retire(state: &AppState, directory: &str, session_id: &str) {
    let parts = PENDING
        .lock()
        .ok()
        .and_then(|mut pending| pending.remove(session_id))
        .unwrap_or_default();
    for part in retired(parts) {
        crate::session::update_part(state, directory, &part, None);
    }
}

#[cfg(test)]
#[path = "office_preview_tests.rs"]
mod tests;
