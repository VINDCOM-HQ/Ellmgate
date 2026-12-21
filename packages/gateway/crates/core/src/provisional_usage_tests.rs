use chrono::Utc;
use uuid::Uuid;

use super::{ProvisionalSettlement, ProvisionalUsage};
use crate::admin::{UsageMeasurement, UsageRecord};
use crate::ids::{TenantId, UserId};
use crate::providers::{ChatMessage, ChatRequest, MessageRole};

fn template() -> UsageRecord {
    UsageRecord {
        tenant_id: TenantId::new(Uuid::new_v4()),
        user_id: UserId::new(Uuid::new_v4()),
        model_id: "gpt-test".into(),
        provider_id: "openai".into(),
        input_tokens: 120,
        output_tokens: 0,
        reasoning_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        agent_id: None,
        session_id: Some("session".into()),
        request_id: Some("request".into()),
        duration_ms: None,
        client_id: None,
        client_type: None,
        usage_source: None,
        persona_name: None,
        occurred_at: Utc::now(),
        measurement_source: UsageMeasurement::Estimated,
        reservation_id: None,
        idempotency_key: None,
    }
}

fn provisional(settlement: Option<ProvisionalSettlement>) -> ProvisionalUsage {
    ProvisionalUsage::new(template(), settlement)
}

#[test]
fn every_provisional_entry_gets_its_own_delivery_key() {
    let first = provisional(None);
    let second = provisional(None);
    assert!(!first.key.is_empty());
    assert_ne!(first.key, second.key);
    assert_eq!(
        first.record.idempotency_key.as_deref(),
        Some(first.key.as_str())
    );
}

#[test]
fn the_estimate_charges_received_output_under_the_same_key() {
    let usage = provisional(None);

    let record = usage.final_estimate(401);

    assert_eq!(record.input_tokens, 120);
    assert_eq!(record.output_tokens, 101);
    assert_eq!(record.measurement_source, UsageMeasurement::Estimated);
    assert_eq!(record.idempotency_key(), Some(usage.key.as_str()));
    assert_eq!(record.tenant_id, usage.record.tenant_id);
}

#[test]
fn an_entry_with_no_output_still_charges_the_prompt() {
    let record = provisional(None).final_estimate(0);
    assert_eq!(record.input_tokens, 120);
    assert_eq!(record.output_tokens, 0);
}

#[test]
fn a_reserved_entry_settles_its_reservation_with_the_estimate() {
    let reservation_id = Uuid::new_v4();
    let usage = provisional(Some(ProvisionalSettlement {
        reservation_id,
        integration_key_id: Some("key-1".into()),
    }));
    let record = usage.final_estimate(40);

    let settle = usage.settle_request(&record);

    let settle = settle.map(|request| {
        (
            request.reservation_id,
            request.input_tokens,
            request.output_tokens,
        )
    });
    assert_eq!(settle, Some((reservation_id, Some(120), Some(10))));
    assert_eq!(record.reservation_id, Some(reservation_id));
}

#[test]
fn an_unreserved_entry_has_nothing_to_settle() {
    let usage = provisional(None);
    let record = usage.final_estimate(40);
    assert!(usage.settle_request(&record).is_none());
}

#[test]
fn the_prompt_estimate_is_never_zero() {
    let empty = ChatRequest::default();
    assert_eq!(ProvisionalUsage::estimated_prompt_tokens(&empty), 1);
    let request = ChatRequest {
        messages: vec![ChatMessage::text(MessageRole::User, "x".repeat(400))],
        ..ChatRequest::default()
    };
    assert_eq!(ProvisionalUsage::estimated_prompt_tokens(&request), 100);
}

#[test]
fn the_sealed_form_round_trips_including_the_key() -> Result<(), serde_json::Error> {
    let usage = provisional(Some(ProvisionalSettlement {
        reservation_id: Uuid::new_v4(),
        integration_key_id: None,
    }));
    let restored: ProvisionalUsage = serde_json::from_slice(&serde_json::to_vec(&usage)?)?;
    assert_eq!(restored.key, usage.key);
    assert_eq!(restored.settlement, usage.settlement);
    assert_eq!(restored.record.input_tokens, usage.record.input_tokens);
    Ok(())
}
