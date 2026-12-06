use crate::manifest::{InputParam, ParamKind};
use serde_json::{Map, Number, Value, json};
use std::collections::BTreeMap;

const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_992.0;

pub fn compile_input_schema(input: &BTreeMap<String, InputParam>) -> Value {
    let mut properties = Map::new();
    let mut required = Vec::new();
    for (name, param) in input {
        let mut property = Map::new();
        property.insert("type".into(), json!(param.kind.as_str()));
        if let Some(description) = &param.description {
            property.insert("description".into(), json!(description));
        }
        if let Some(allowed) = &param.allowed {
            property.insert("enum".into(), json!(allowed));
        }
        properties.insert(name.clone(), Value::Object(property));
        if param.required {
            required.push(name.clone());
        }
    }
    json!({
        "type": "object",
        "properties": Value::Object(properties),
        "required": required,
        "additionalProperties": false,
    })
}

#[derive(Debug, Clone, PartialEq)]
pub struct ValidateResult {
    pub ok: bool,
    pub values: Map<String, Value>,
    pub errors: Vec<String>,
}

pub fn validate_args(
    input: &BTreeMap<String, InputParam>,
    args: &Map<String, Value>,
) -> ValidateResult {
    let mut values = Map::new();
    let mut errors: Vec<String> = args
        .keys()
        .filter(|key| !input.contains_key(*key))
        .map(|key| format!("unexpected argument \"{key}\""))
        .collect();

    for (name, param) in input {
        match args.get(name).filter(|value| !value.is_null()) {
            None => {
                if let Some(default) = &param.default {
                    values.insert(name.clone(), default.clone());
                } else if param.required {
                    errors.push(format!("missing required argument \"{name}\""));
                }
            }
            Some(value) => match coerce(value, param.kind) {
                None => errors.push(format!(
                    "argument \"{name}\" must be a {}",
                    param.kind.as_str()
                )),
                Some(coerced) => match (&param.allowed, &coerced) {
                    (Some(allowed), Value::String(text)) if !allowed.contains(text) => {
                        errors.push(format!(
                            "argument \"{name}\" must be one of {}",
                            allowed.join(", ")
                        ));
                    }
                    _ => {
                        values.insert(name.clone(), coerced);
                    }
                },
            },
        }
    }

    ValidateResult {
        ok: errors.is_empty(),
        values,
        errors,
    }
}

fn coerce(value: &Value, kind: ParamKind) -> Option<Value> {
    match kind {
        ParamKind::String => value.as_str().map(|text| Value::String(text.to_string())),
        ParamKind::Boolean => match value {
            Value::Bool(flag) => Some(Value::Bool(*flag)),
            Value::String(text) if text == "true" => Some(Value::Bool(true)),
            Value::String(text) if text == "false" => Some(Value::Bool(false)),
            _ => None,
        },
        ParamKind::Number | ParamKind::Integer => coerce_number(value, kind),
    }
}

fn coerce_number(value: &Value, kind: ParamKind) -> Option<Value> {
    let number = match value {
        Value::Number(number) => number.as_f64(),
        Value::String(text) => text.parse::<f64>().ok(),
        _ => None,
    }?;
    if !number.is_finite() || (kind == ParamKind::Integer && number.fract() != 0.0) {
        return None;
    }
    if number.fract() == 0.0 && number.abs() < MAX_SAFE_INTEGER {
        Some(Value::Number(Number::from(number as i64)))
    } else {
        Number::from_f64(number).map(Value::Number)
    }
}
