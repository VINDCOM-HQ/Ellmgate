use super::*;

const RESERVATION: &str = "33333333-3333-4333-8333-333333333333";

fn reservation_body(requires_output_bound: bool) -> Vec<u8> {
    format!(
        r#"{{"data":{{"reservationId":"{RESERVATION}","requiresOutputBound":{requires_output_bound}}}}}"#
    )
    .into_bytes()
}

#[test]
fn a_created_or_replayed_reservation_is_reserved() {
    for status in [201, 200] {
        let decision = BudgetDecision::from_reply(status, None, &reservation_body(true));
        assert!(matches!(
            decision,
            Some(BudgetDecision::Reserved(BudgetReservation {
                requires_output_bound: true,
                ..
            }))
        ));
    }
}

#[test]
fn no_content_means_no_policy_applies() {
    assert_eq!(
        BudgetDecision::from_reply(204, None, b""),
        Some(BudgetDecision::NoPolicy)
    );
}

#[test]
fn refusals_are_read_from_status_and_code_together() {
    assert_eq!(
        BudgetDecision::from_reply(429, Some("budget_exceeded"), b"{}"),
        Some(BudgetDecision::Refused(BudgetRefusal::BudgetExceeded))
    );
    assert_eq!(
        BudgetDecision::from_reply(403, Some("account_suspended"), b"{}"),
        Some(BudgetDecision::Refused(BudgetRefusal::AccountSuspended))
    );
    assert_eq!(
        BudgetDecision::from_reply(422, Some("insufficient_estimate"), b"{}"),
        Some(BudgetDecision::Refused(BudgetRefusal::InsufficientEstimate))
    );
}

#[test]
fn anything_else_never_authorises_dispatch() {
    for (status, code, body) in [
        (200, None, br#"{"data":{"kind":"allow"}}"#.as_slice()),
        (201, None, br#"{"data":{"reservationId":"x"}}"#.as_slice()),
        (429, Some("rate_limited"), b"{}".as_slice()),
        (403, Some("forbidden"), b"{}".as_slice()),
        (409, Some("idempotency_key_reused"), b"{}".as_slice()),
        (503, None, b"".as_slice()),
    ] {
        assert_eq!(BudgetDecision::from_reply(status, code, body), None);
    }
}

#[test]
fn the_reservation_body_never_carries_the_idempotency_key() -> Result<(), serde_json::Error> {
    let request = IntegrationBudgetReserve {
        idempotency_key: uuid::Uuid::nil(),
        provider: "openai".into(),
        model: "gpt-5".into(),
        estimated_input_tokens: Some(1),
        estimated_output_tokens: None,
    };
    let body = serde_json::to_value(&request)?;
    assert_eq!(
        body,
        serde_json::json!({
            "provider": "openai",
            "model": "gpt-5",
            "estimatedInputTokens": 1,
            "estimatedOutputTokens": null
        })
    );
    Ok(())
}

#[test]
fn settlements_are_read_from_status_and_code() {
    assert_eq!(
        BudgetSettlement::from_reply(200, None, br#"{"data":{"idempotent":false}}"#),
        BudgetSettlement::Settled
    );
    assert_eq!(
        BudgetSettlement::from_reply(200, None, br#"{"data":{"idempotent":true}}"#),
        BudgetSettlement::AlreadySettled
    );
    assert_eq!(
        BudgetSettlement::from_reply(404, Some("reservation_not_found"), b"{}"),
        BudgetSettlement::ReservationNotFound
    );
    assert_eq!(
        BudgetSettlement::from_reply(409, Some("settlement_conflict"), b"{}"),
        BudgetSettlement::Conflict
    );
    assert_eq!(
        BudgetSettlement::from_reply(422, Some("actual_usage_unknown"), b"{}"),
        BudgetSettlement::UsageUnknown
    );
    assert_eq!(
        BudgetSettlement::from_reply(200, None, br#"{"data":{"settled":true}}"#),
        BudgetSettlement::Rejected
    );
    assert_eq!(
        BudgetSettlement::from_reply(404, Some("not_found"), b"{}"),
        BudgetSettlement::Rejected
    );
}

#[test]
fn a_reservation_carries_the_first_soft_budget_warning_of_the_period() {
    let body = format!(
        r#"{{"data":{{"reservationId":"{RESERVATION}","requiresOutputBound":false,"budgetWarning":{{"policyId":"44444444-4444-4444-8444-444444444444","scopeType":"user","periodType":"daily","periodStart":"2026-11-28T00:00:00.000Z","limitKind":"tokens"}}}}}}"#
    );
    let Some(BudgetDecision::Reserved(reservation)) =
        BudgetDecision::from_reply(201, None, body.as_bytes())
    else {
        panic!("a reservation with a warning is still a reservation");
    };
    let warning = reservation.budget_warning.expect("the warning is kept");
    assert_eq!(warning.scope_type, "user");
    assert_eq!(warning.period_type, "daily");
    assert_eq!(warning.limit_kind, "tokens");
    assert_eq!(warning.period_start, "2026-11-28T00:00:00.000Z");
}

#[test]
fn a_reservation_without_a_warning_has_none() {
    let Some(BudgetDecision::Reserved(reservation)) =
        BudgetDecision::from_reply(201, None, &reservation_body(true))
    else {
        panic!("reserved");
    };
    assert!(reservation.budget_warning.is_none());
}
