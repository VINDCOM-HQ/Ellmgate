use serde_json::{Map, Value, json};

use crate::error::{BadRequestInfo, GatewayError, Result};
use crate::providers::{ToolDefinition, ToolFunction};
use crate::routes::chat::ClientAttachment;

pub(super) const UNKNOWN_PARAMETER: &str = "unknown parameter";
pub(super) const UNSUPPORTED_PARAMETER: &str = "unsupported parameter";
pub(super) const UNSUPPORTED_VALUE: &str = "unsupported parameter value";
pub(super) const INVALID_VALUE: &str = "invalid parameter value";
pub(super) const MISSING_PARAMETER: &str = "missing required parameter";

pub(super) type DefaultCheck = fn(&Value) -> bool;

pub(super) struct FieldPolicy {
    pub honoured: &'static [&'static str],
    pub default_only: &'static [(&'static str, DefaultCheck)],
    pub unsupported: &'static [&'static str],
}

pub(super) fn refuse(detail: &str, param: impl Into<String>) -> GatewayError {
    GatewayError::BadRequest(BadRequestInfo::with_param(detail, param))
}

pub(super) fn join(prefix: &str, key: &str) -> String {
    if prefix.is_empty() {
        key.to_string()
    } else {
        format!("{prefix}.{key}")
    }
}

pub(super) fn object<'a>(value: &'a Value, param: &str) -> Result<&'a Map<String, Value>> {
    value
        .as_object()
        .ok_or_else(|| refuse(INVALID_VALUE, param))
}

pub(super) fn present<'a>(obj: &'a Map<String, Value>, key: &str) -> Option<&'a Value> {
    obj.get(key).filter(|value| !value.is_null())
}

pub(super) fn required_str<'a>(
    obj: &'a Map<String, Value>,
    key: &str,
    prefix: &str,
) -> Result<&'a str> {
    match present(obj, key) {
        None => Err(refuse(MISSING_PARAMETER, join(prefix, key))),
        Some(value) => value
            .as_str()
            .ok_or_else(|| refuse(INVALID_VALUE, join(prefix, key))),
    }
}

pub(super) fn optional_str<'a>(
    obj: &'a Map<String, Value>,
    key: &str,
    prefix: &str,
) -> Result<Option<&'a str>> {
    match present(obj, key) {
        None => Ok(None),
        Some(value) => value
            .as_str()
            .map(Some)
            .ok_or_else(|| refuse(INVALID_VALUE, join(prefix, key))),
    }
}

pub(super) fn check_fields(
    obj: &Map<String, Value>,
    policy: &FieldPolicy,
    prefix: &str,
) -> Result<()> {
    for (key, value) in obj {
        if value.is_null() || policy.honoured.contains(&key.as_str()) {
            continue;
        }
        let param = join(prefix, key);
        if let Some((_, is_default)) = policy.default_only.iter().find(|(name, _)| name == key) {
            if is_default(value) {
                continue;
            }
            return Err(refuse(UNSUPPORTED_VALUE, param));
        }
        if policy.unsupported.contains(&key.as_str()) {
            return Err(refuse(UNSUPPORTED_PARAMETER, param));
        }
        return Err(refuse(UNKNOWN_PARAMETER, param));
    }
    Ok(())
}

pub(super) fn is_true(value: &Value) -> bool {
    value.as_bool() == Some(true)
}

pub(super) fn is_false(value: &Value) -> bool {
    value.as_bool() == Some(false)
}

pub(super) fn is_one(value: &Value) -> bool {
    value.as_u64() == Some(1)
}

pub(super) fn is_empty_object(value: &Value) -> bool {
    value.as_object().is_some_and(Map::is_empty)
}

pub(super) fn is_empty_array(value: &Value) -> bool {
    value.as_array().is_some_and(Vec::is_empty)
}

pub(super) fn is_auto(value: &Value) -> bool {
    value.as_str() == Some("auto")
}

pub(super) fn is_medium(value: &Value) -> bool {
    value.as_str() == Some("medium")
}

pub(super) fn is_disabled(value: &Value) -> bool {
    value.as_str() == Some("disabled")
}

pub(super) fn is_text_only(value: &Value) -> bool {
    value
        .as_array()
        .is_some_and(|items| items.len() == 1 && items[0].as_str() == Some("text"))
}

pub(super) fn push_line(out: &str, text: &str) -> String {
    if out.is_empty() {
        text.to_string()
    } else {
        format!("{out}\n{text}")
    }
}

pub(super) enum ImageRef {
    Attachment(ClientAttachment),
    Remote(String),
}

pub(super) fn image_reference(url: &str, param: &str) -> Result<ImageRef> {
    if let Some(rest) = url.strip_prefix("data:") {
        let (meta, data) = rest
            .split_once(',')
            .ok_or_else(|| refuse("invalid image data url", param))?;
        let mime_type = meta
            .strip_suffix(";base64")
            .ok_or_else(|| refuse("image data url must be base64", param))?;
        if mime_type.is_empty() || !mime_type.starts_with("image/") {
            return Err(refuse("unsupported image mime type", param));
        }
        return Ok(ImageRef::Attachment(ClientAttachment {
            filename: format!("image.{}", mime_extension(mime_type)),
            mime_type: mime_type.to_string(),
            data_base64: data.to_string(),
        }));
    }
    if url.starts_with("http://") || url.starts_with("https://") {
        return Ok(ImageRef::Remote(url.to_string()));
    }
    Err(refuse("unsupported image url scheme", param))
}

fn mime_extension(mime: &str) -> &'static str {
    match mime {
        "image/jpeg" => "jpg",
        "image/png" => "png",
        "image/gif" => "gif",
        "image/webp" => "webp",
        _ => "bin",
    }
}

pub(super) fn check_image_detail(obj: &Map<String, Value>, prefix: &str) -> Result<()> {
    match present(obj, "detail") {
        None => Ok(()),
        Some(value) if is_auto(value) => Ok(()),
        Some(_) => Err(refuse(UNSUPPORTED_VALUE, join(prefix, "detail"))),
    }
}

const FUNCTION_FIELDS: FieldPolicy = FieldPolicy {
    honoured: &["name", "description", "parameters"],
    default_only: &[("strict", is_false)],
    unsupported: &[],
};

pub(super) fn function_tool(
    function: &Map<String, Value>,
    prefix: &str,
    extra: &[&str],
) -> Result<ToolDefinition> {
    let own = function
        .iter()
        .filter(|(key, _)| !extra.contains(&key.as_str()))
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect::<Map<String, Value>>();
    check_fields(&own, &FUNCTION_FIELDS, prefix)?;
    let name = required_str(function, "name", prefix)?;
    if name.is_empty() {
        return Err(refuse(INVALID_VALUE, join(prefix, "name")));
    }
    let description = optional_str(function, "description", prefix)?;
    let parameters = match present(function, "parameters") {
        None => json!({ "type": "object", "properties": {} }),
        Some(Value::Object(schema)) => Value::Object(schema.clone()),
        Some(_) => return Err(refuse(INVALID_VALUE, join(prefix, "parameters"))),
    };
    Ok(ToolDefinition {
        r#type: "function".to_string(),
        function: ToolFunction {
            name: name.to_string(),
            description: description.map(str::to_string),
            parameters,
        },
    })
}

pub(super) fn tool_choice_mode(value: &Value) -> bool {
    matches!(value.as_str(), Some("none" | "auto" | "required"))
}
