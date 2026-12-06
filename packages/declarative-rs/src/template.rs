use serde_json::Value;
use std::fmt;

const FORBIDDEN_KEYS: [&str; 3] = ["__proto__", "prototype", "constructor"];
const ALLOWED_FILTERS: [&str; 6] = ["default", "json", "urlencode", "lower", "upper", "trim"];
const TRUSTED_URL_NAMESPACE: &str = "config";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RenderMode {
    Text,
    Url,
    Header,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TemplateError(pub String);

impl fmt::Display for TemplateError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for TemplateError {}

#[derive(Debug, Clone)]
struct Filter {
    name: String,
    arg: Option<String>,
}

#[derive(Debug, Clone)]
struct Interpolation {
    path: Vec<String>,
    filters: Vec<Filter>,
}

#[derive(Debug, Clone)]
enum Segment {
    Literal(String),
    Interp(Interpolation),
}

fn is_path_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

fn find_close(template: &str, from: usize) -> Option<usize> {
    template.get(from..)?.find("}}").map(|offset| from + offset)
}

fn parse_template(template: &str) -> Result<Vec<Segment>, TemplateError> {
    let mut segments = Vec::new();
    let bytes = template.as_bytes();
    let mut index = 0;
    let mut last = 0;
    while index + 1 < bytes.len() {
        if bytes[index] == b'{'
            && bytes[index + 1] == b'{'
            && let Some(close) = find_close(template, index + 2)
        {
            if index > last {
                segments.push(Segment::Literal(template[last..index].to_string()));
            }
            segments.push(Segment::Interp(parse_interpolation(
                &template[index + 2..close],
            )?));
            index = close + 2;
            last = index;
            continue;
        }
        index += 1;
    }
    if last < template.len() {
        segments.push(Segment::Literal(template[last..].to_string()));
    }
    Ok(segments)
}

fn parse_interpolation(body: &str) -> Result<Interpolation, TemplateError> {
    let parts: Vec<&str> = body.split('|').map(str::trim).collect();
    let path_expr = parts.first().copied().unwrap_or("");
    if path_expr.is_empty() {
        return Err(TemplateError(String::from("empty interpolation")));
    }
    let mut path = Vec::new();
    for segment in path_expr.split('.').map(str::trim) {
        if !is_path_segment(segment) {
            return Err(TemplateError(format!("invalid path segment \"{segment}\"")));
        }
        if FORBIDDEN_KEYS.contains(&segment) {
            return Err(TemplateError(format!(
                "forbidden path segment \"{segment}\""
            )));
        }
        path.push(segment.to_string());
    }
    let mut filters = Vec::new();
    for raw in parts.iter().skip(1) {
        let filter = parse_filter(raw);
        if !ALLOWED_FILTERS.contains(&filter.name.as_str()) {
            return Err(TemplateError(format!("unknown filter \"{}\"", filter.name)));
        }
        filters.push(filter);
    }
    Ok(Interpolation { path, filters })
}

fn unquote(arg: &str) -> &str {
    let quoted = arg.len() >= 2
        && ((arg.starts_with('"') && arg.ends_with('"'))
            || (arg.starts_with('\'') && arg.ends_with('\'')));
    if quoted { &arg[1..arg.len() - 1] } else { arg }
}

fn parse_filter(raw: &str) -> Filter {
    match raw.split_once(':') {
        Some((name, arg)) => Filter {
            name: name.trim().to_string(),
            arg: Some(unquote(arg.trim()).to_string()),
        },
        None => Filter {
            name: raw.trim().to_string(),
            arg: None,
        },
    }
}

fn resolve_path<'a>(context: &'a Value, path: &[String]) -> Option<&'a Value> {
    path.iter().try_fold(context, |current, segment| {
        current.as_object()?.get(segment)
    })
}

fn apply_filter(current: Value, filter: &Filter) -> Value {
    match filter.name.as_str() {
        "default" => {
            let empty = current.is_null() || current.as_str().is_some_and(str::is_empty);
            if empty {
                Value::String(filter.arg.clone().unwrap_or_default())
            } else {
                current
            }
        }
        "json" => Value::String(serde_json::to_string(&current).unwrap_or_else(|_| "null".into())),
        "urlencode" => Value::String(encode_uri_component(&scalar_to_string(&current))),
        "lower" => Value::String(scalar_to_string(&current).to_lowercase()),
        "upper" => Value::String(scalar_to_string(&current).to_uppercase()),
        "trim" => Value::String(scalar_to_string(&current).trim().to_string()),
        _ => current,
    }
}

fn apply_filters(value: Option<&Value>, filters: &[Filter]) -> Value {
    filters
        .iter()
        .fold(value.cloned().unwrap_or(Value::Null), apply_filter)
}

pub fn scalar_to_string(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => number.to_string(),
        other => serde_json::to_string(other).unwrap_or_default(),
    }
}

pub fn render_string(
    template: &str,
    context: &Value,
    mode: RenderMode,
) -> Result<String, TemplateError> {
    let mut out = String::new();
    for segment in parse_template(template)? {
        match segment {
            Segment::Literal(text) => out.push_str(&text),
            Segment::Interp(interp) => {
                let resolved = apply_filters(resolve_path(context, &interp.path), &interp.filters);
                out.push_str(&encode_for_mode(
                    &scalar_to_string(&resolved),
                    mode,
                    &interp,
                ));
            }
        }
    }
    Ok(out)
}

fn encode_for_mode(value: &str, mode: RenderMode, interp: &Interpolation) -> String {
    match mode {
        RenderMode::Url => {
            let already_encoded = interp
                .filters
                .iter()
                .any(|filter| filter.name == "urlencode");
            let trusted = interp
                .path
                .first()
                .is_some_and(|namespace| namespace == TRUSTED_URL_NAMESPACE);
            if already_encoded || trusted {
                value.to_string()
            } else {
                encode_uri_component(value)
            }
        }
        RenderMode::Header => value
            .chars()
            .filter(|character| {
                let code = u32::from(*character);
                code >= 0x20 && code != 0x7f
            })
            .collect(),
        RenderMode::Text => value.to_string(),
    }
}

pub fn encode_uri_component(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        let unreserved = byte.is_ascii_alphanumeric()
            || matches!(
                byte,
                b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')'
            );
        if unreserved {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn single_interpolation(template: &str) -> Option<Interpolation> {
    let mut segments = parse_template(template).ok()?;
    match (segments.len(), segments.pop()) {
        (1, Some(Segment::Interp(interp))) => Some(interp),
        _ => None,
    }
}

pub fn render_json(node: &Value, context: &Value) -> Result<Value, TemplateError> {
    match node {
        Value::String(text) => match single_interpolation(text) {
            Some(interp) => Ok(apply_filters(
                resolve_path(context, &interp.path),
                &interp.filters,
            )),
            None => Ok(Value::String(render_string(
                text,
                context,
                RenderMode::Text,
            )?)),
        },
        Value::Array(items) => items
            .iter()
            .map(|item| render_json(item, context))
            .collect::<Result<Vec<_>, _>>()
            .map(Value::Array),
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (key, value) in map {
                if FORBIDDEN_KEYS.contains(&key.as_str()) {
                    continue;
                }
                out.insert(key.clone(), render_json(value, context)?);
            }
            Ok(Value::Object(out))
        }
        other => Ok(other.clone()),
    }
}
