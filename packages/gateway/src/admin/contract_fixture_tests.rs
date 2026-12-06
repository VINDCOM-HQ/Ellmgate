use std::collections::BTreeSet;

use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

use super::contract_fixture_checks::ROUTES;

const EXCHANGES: &str = include_str!(
    "../../../platform-core/test/fixtures/internal-api/console-gateway.exchanges.json"
);
const CATALOGUE: &str =
    include_str!("../../../platform-core/test/fixtures/internal-api/console-gateway.routes.json");

pub(super) type Reader = fn(&Value) -> Result<(), String>;
pub(super) type Sample = fn() -> Value;

pub(super) enum Check {
    Reads(&'static str, Reader),
    Emits(&'static str, Sample),
    NotHandled(&'static str),
}

pub(super) struct Coverage {
    pub id: &'static str,
    pub checks: &'static [Check],
}

pub(super) fn read<T: DeserializeOwned>(value: &Value) -> Result<(), String> {
    serde_json::from_value::<T>(value.clone())
        .map(|_| ())
        .map_err(|error| error.to_string())
}

pub(super) fn emitted<T: Serialize>(sample: T) -> Value {
    serde_json::to_value(sample).unwrap_or_else(|error| panic!("sample encodes: {error}"))
}

fn exchange(id: &str) -> Value {
    let document: Value = serde_json::from_str(EXCHANGES).expect("exchanges parse");
    document["exchanges"][id].clone()
}

fn part<'a>(value: &'a Value, pointer: &str) -> &'a Value {
    value
        .pointer(pointer)
        .unwrap_or_else(|| panic!("no {pointer} in the exchange"))
}

fn widened(value: &Value) -> Value {
    let mut copy = value.clone();
    let target = match &mut copy {
        Value::Array(items) => items.first_mut(),
        other => Some(other),
    };
    if let Some(Value::Object(map)) = target {
        map.insert("unexpectedField".into(), Value::Bool(true));
    }
    copy
}

fn catalogued_ids() -> BTreeSet<String> {
    let document: Value = serde_json::from_str(CATALOGUE).expect("catalogue parses");
    document["routes"]
        .as_array()
        .expect("routes")
        .iter()
        .filter_map(|route| route["id"].as_str().map(str::to_string))
        .collect()
}

fn pointer_of(check: &Check) -> Option<&'static str> {
    match check {
        Check::Reads(pointer, _) | Check::Emits(pointer, _) => Some(pointer),
        Check::NotHandled(_) => None,
    }
}

#[test]
fn every_catalogued_route_has_exactly_one_gateway_coverage_entry() {
    let covered: Vec<&str> = ROUTES.iter().map(|route| route.id).collect();
    let unique: BTreeSet<String> = covered.iter().map(|id| (*id).to_string()).collect();
    assert_eq!(unique.len(), covered.len(), "a route is listed twice");
    assert_eq!(unique, catalogued_ids());
}

#[test]
fn every_body_in_an_exchange_is_checked_against_a_gateway_dto() {
    for route in ROUTES {
        let value = exchange(route.id);
        let handled_elsewhere = route
            .checks
            .iter()
            .any(|check| matches!(check, Check::NotHandled(reason) if !reason.trim().is_empty()));
        for body in ["request", "response"] {
            if value.get(body).is_none() || handled_elsewhere {
                continue;
            }
            let prefix = format!("/{body}");
            assert!(
                route
                    .checks
                    .iter()
                    .filter_map(pointer_of)
                    .any(|pointer| pointer.starts_with(&prefix)),
                "{}: the {body} has no gateway DTO check",
                route.id
            );
        }
    }
}

#[test]
fn the_gateway_dtos_read_every_exchange_they_consume() {
    for route in ROUTES {
        let value = exchange(route.id);
        for check in route.checks {
            if let Check::Reads(pointer, reader) = check {
                reader(part(&value, pointer))
                    .unwrap_or_else(|error| panic!("{} {pointer}: {error}", route.id));
            }
        }
    }
}

#[test]
fn the_gateway_dtos_refuse_fields_outside_the_contract() {
    for route in ROUTES {
        let value = exchange(route.id);
        for check in route.checks {
            if let Check::Reads(pointer, reader) = check {
                assert!(
                    reader(&widened(part(&value, pointer))).is_err(),
                    "{} {pointer} accepted an unknown field",
                    route.id
                );
            }
        }
    }
}

#[test]
fn the_gateway_emits_exactly_the_exchange_bodies() {
    for route in ROUTES {
        let value = exchange(route.id);
        for check in route.checks {
            if let Check::Emits(pointer, sample) = check {
                assert_eq!(
                    &sample(),
                    part(&value, pointer),
                    "{} {pointer} differs from what the gateway sends",
                    route.id
                );
            }
        }
    }
}

#[test]
fn a_settlement_reply_outside_the_contract_is_rejected() {
    use gateway_core::admin::BudgetSettlement;
    assert_eq!(
        BudgetSettlement::from_reply(200, None, br#"{"data":{"idempotent":true}}"#),
        BudgetSettlement::AlreadySettled
    );
    assert_eq!(
        BudgetSettlement::from_reply(409, Some("settlement_conflict"), b"{}"),
        BudgetSettlement::Conflict
    );
    for body in [
        &br#"{"idempotent":false}"#[..],
        br#"{"data":{"settled":true,"idempotent":false}}"#,
        br#"{"data":{"idempotent":false,"extra":1}}"#,
        b"not json",
    ] {
        assert_eq!(
            BudgetSettlement::from_reply(200, None, body),
            BudgetSettlement::Rejected
        );
    }
}
