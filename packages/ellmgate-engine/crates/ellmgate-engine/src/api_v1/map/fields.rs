use ellmgate_engine_api::{JsonObject, Timestamp};
use serde::de::DeserializeOwned;
use serde_json::Value;

pub(crate) fn text(value: &Value, key: &str) -> String {
    opt_text(value, key).unwrap_or_default()
}

pub(crate) fn opt_text(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_string)
}

pub(crate) fn number(value: &Value, key: &str) -> u64 {
    opt_number(value, key).unwrap_or(0)
}

pub(crate) fn opt_number(value: &Value, key: &str) -> Option<u64> {
    value.get(key).and_then(|field| {
        field
            .as_u64()
            .or_else(|| field.as_f64().filter(|n| *n >= 0.0).map(|n| n as u64))
    })
}

pub(crate) fn float(value: &Value, key: &str) -> f64 {
    value.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

pub(crate) fn opt_bool(value: &Value, key: &str) -> Option<bool> {
    value.get(key).and_then(Value::as_bool)
}

pub(crate) fn object(value: &Value, key: &str) -> JsonObject {
    opt_object(value, key).unwrap_or_default()
}

pub(crate) fn opt_object(value: &Value, key: &str) -> Option<JsonObject> {
    value.get(key).and_then(Value::as_object).cloned()
}

pub(crate) fn typed<T: DeserializeOwned>(value: &Value, key: &str) -> Option<T> {
    value
        .get(key)
        .filter(|field| !field.is_null())
        .and_then(|field| serde_json::from_value(field.clone()).ok())
}

pub(crate) fn opt_timestamp(value: &Value, key: &str) -> Option<Timestamp> {
    opt_number(value, key).map(Timestamp::from_millis)
}

pub(crate) fn time(value: &Value, key: &str) -> Option<Timestamp> {
    value.get("time").and_then(|time| opt_timestamp(time, key))
}

pub(crate) fn strings(value: &Value, key: &str) -> Vec<String> {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn order(value: &Value) -> u64 {
    number(value, "order")
}
