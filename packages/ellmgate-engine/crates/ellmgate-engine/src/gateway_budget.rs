use ellmgate_gateway_api::turn_events::BudgetWarned;
use serde_json::{Map, Value};

pub const BUDGET_WARNING_HEADER: &str = "x-ellmgate-budget-warning";
const SOFT_LIMIT_REACHED: &str = "soft_limit_reached";
const MAX_HEADER_BYTES: usize = 256;

fn wire_field(name: &str) -> Option<&'static str> {
    match name {
        "scope" => Some("scope"),
        "period" => Some("period"),
        "limit" => Some("limit"),
        "period_start" => Some("periodStart"),
        _ => None,
    }
}

fn parameters<'a>(parts: impl Iterator<Item = &'a str>) -> Option<Map<String, Value>> {
    let mut fields = Map::new();
    for part in parts {
        let (name, value) = part.trim().split_once('=')?;
        let Some(field) = wire_field(name.trim()) else {
            continue;
        };
        let previous = fields.insert(field.to_string(), Value::String(value.trim().to_string()));
        if previous.is_some() {
            return None;
        }
    }
    Some(fields)
}

#[must_use]
pub fn parse_budget_warning(raw: &str) -> Option<BudgetWarned> {
    if raw.len() > MAX_HEADER_BYTES {
        return None;
    }
    let mut parts = raw.split(';');
    if parts.next()?.trim() != SOFT_LIMIT_REACHED {
        return None;
    }
    serde_json::from_value(Value::Object(parameters(parts)?)).ok()
}

#[must_use]
pub fn budget_warning_from(headers: &reqwest::header::HeaderMap) -> Option<BudgetWarned> {
    parse_budget_warning(headers.get(BUDGET_WARNING_HEADER)?.to_str().ok()?)
}
