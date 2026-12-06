use std::collections::BTreeSet;

use ellmgate_gateway_api::web::WebEgressDetail;
use ellmgate_web_category_pack::{DenialCode, Reason};
use serde::Deserialize;

use super::*;
use crate::web::event_detail::{access_detail, egress_detail};
use crate::web::event_host::with_recordable_host;
use crate::web::tool_args::Violation;

const SHARED_DETAILS: &str = include_str!("../../tests/fixtures/web-access-event-details.json");

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SharedDetails {
    details: Vec<WebAccessDetail>,
    client_details: Vec<WebEgressDetail>,
}

fn shared() -> SharedDetails {
    serde_json::from_str(SHARED_DETAILS).unwrap()
}

#[test]
fn the_shared_detail_list_matches_the_closed_vocabulary() {
    let shared = shared();
    let listed: BTreeSet<String> = shared
        .details
        .iter()
        .map(|detail| serde_json::to_string(detail).unwrap())
        .collect();
    let declared: BTreeSet<String> = WebAccessDetail::ALL
        .iter()
        .map(|detail| serde_json::to_string(detail).unwrap())
        .collect();
    assert_eq!(listed, declared);
    assert_eq!(shared.client_details, WebEgressDetail::ALL.to_vec());
}

#[test]
fn every_denial_code_maps_onto_the_same_access_and_egress_detail() {
    for code in DenialCode::ALL {
        let access = serde_json::to_value(access_detail(code)).unwrap();
        let egress = serde_json::to_value(egress_detail(code)).unwrap();
        assert_eq!(access, serde_json::json!(code.as_str()));
        assert_eq!(egress, serde_json::json!(code.as_str()));
    }
}

#[test]
fn every_failure_code_maps_to_a_detail_without_a_category() {
    for error in [
        WebError::denied_for("a.example", &Reason::CustomDomain),
        WebError::private_address("10.0.0.1"),
        WebError::fetch_failed(crate::web::error::FetchFailure::FetchFailed),
        WebError::unavailable(crate::web::error::Unavailability::ServiceUnavailable),
        WebError::rate_limited(),
        WebError::internal(),
        WebError::invalid("", "x"),
    ] {
        let (_, detail) = classify_failure(&error);
        assert!(detail.category_id.is_none());
        assert_ne!(detail.detail, WebAccessDetail::Category);
    }
}

#[test]
fn a_category_denial_carries_its_category_in_a_separate_field() {
    let denied = WebError::denied_for("a.example", &Reason::Category(String::from("adult")));
    let (_, detail) = classify_failure(&denied);
    assert_eq!(detail.detail, WebAccessDetail::Category);
    assert_eq!(detail.category_id.as_deref(), Some("adult"));
    let recorded = fetch_event("user-1", Some("a.example"), &Err(denied), &[]);
    assert_eq!(recorded.detail, Some(WebAccessDetail::Category));
    assert_eq!(recorded.category_id.as_deref(), Some("adult"));
    assert!(!recorded.client_reported);
}

#[test]
fn every_tool_violation_maps_to_its_detail() {
    for (violation, expected) in [
        (
            Violation::Listed(String::from("a.example"), Reason::CustomDomain),
            WebAccessDetail::Policy,
        ),
        (
            Violation::Listed(String::from("a.example"), Reason::ThreatFeed),
            WebAccessDetail::ThreatFeed,
        ),
        (Violation::TooManyUrls, WebAccessDetail::TooManyUrls),
        (Violation::TooDeep, WebAccessDetail::ArgumentsTooDeep),
        (Violation::Unparseable, WebAccessDetail::UnparseableUrl),
    ] {
        assert_eq!(violation.detail().detail, expected);
    }
}

#[test]
fn an_unrecognised_host_block_is_recorded_without_its_host() {
    let refusal = WebError::denied_for("a..b.example", &Reason::UnrecognisedHost);
    assert_eq!(refusal.reason(), Some("unrecognised_host"));
    assert_eq!(refusal.message(), crate::web::error::ACCESS_DENIED_MESSAGE);
    let recorded = with_recordable_host(fetch_event(
        "user-1",
        Some("a..b.example"),
        &Err(refusal),
        &[],
    ));
    assert_eq!(recorded.outcome, WebAccessOutcome::Blocked);
    assert!(recorded.host.is_none());
    assert_eq!(recorded.detail, Some(WebAccessDetail::UnrecognisedHost));
}
