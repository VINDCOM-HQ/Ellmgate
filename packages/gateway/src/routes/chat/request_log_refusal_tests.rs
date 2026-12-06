use std::time::Duration;

use uuid::Uuid;

use super::super::request_log_delivery::{MAX_HELD_REQUEST_LOGS, RequestLogDelivery};
use super::*;
use crate::console_refusal::RefusalBackoff;
use crate::ids::{TenantId, UserId};
use crate::test_support::fake_admin::FakeAdmin;

fn record() -> RequestLogRecord {
    let authed = AuthContext::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()));
    let model = ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-test".into(),
    };
    build_openai_nonstream_request_log(
        &authed,
        &model,
        Uuid::new_v4(),
        RequestLogResult {
            outcome: "success",
            error_class: "none",
            error_code: None,
            latency_ms: Some(5),
            input_tokens: None,
            output_tokens: None,
        },
    )
}

fn backoff() -> RequestLogDelivery {
    RequestLogDelivery::new(RefusalBackoff::new(
        Duration::from_secs(60),
        Duration::from_secs(1800),
        Duration::from_secs(300),
    ))
}

fn delivery(refusal: RefusalBackoff) -> RequestLogDelivery {
    RequestLogDelivery::new(refusal)
}

fn licence(tier: crate::admin::LicenseTier) -> crate::admin::LicenseStatus {
    licence_in(tier, crate::admin::LicenseState::Active)
}

fn licence_in(
    tier: crate::admin::LicenseTier,
    status: crate::admin::LicenseState,
) -> crate::admin::LicenseStatus {
    crate::admin::LicenseStatus {
        status,
        enforced: true,
        licensed: true,
        tier,
        expires_at: None,
        entitlement_token: None,
        audit_trail: None,
    }
}

#[tokio::test]
async fn a_licence_refusal_pauses_request_log_delivery() {
    let admin = FakeAdmin {
        request_log_refused: true,
        ..FakeAdmin::default()
    };
    let refusal = backoff();
    assert!(send_request_log(&admin, record(), &refusal).await);
    for _ in 0..5 {
        assert!(!send_request_log(&admin, record(), &refusal).await);
    }
    assert_eq!(
        admin.request_logs(),
        1,
        "the console is asked once, then left alone"
    );
    assert!(refusal.refusal().is_paused(std::time::Instant::now()));
}

#[tokio::test]
async fn an_accepted_request_log_keeps_delivery_flowing() {
    let admin = FakeAdmin::default();
    let refusal = backoff();
    for _ in 0..3 {
        assert!(send_request_log(&admin, record(), &refusal).await);
    }
    assert_eq!(admin.request_logs(), 3);
    assert!(!refusal.refusal().is_paused(std::time::Instant::now()));
}

#[tokio::test]
async fn delivery_resumes_after_the_pause_and_a_success_clears_the_streak() {
    let admin = FakeAdmin {
        request_log_refused: true,
        ..FakeAdmin::default()
    };
    let refusal = delivery(RefusalBackoff::new(
        Duration::ZERO,
        Duration::ZERO,
        Duration::ZERO,
    ));
    assert!(send_request_log(&admin, record(), &refusal).await);
    assert!(send_request_log(&admin, record(), &refusal).await);
    assert_eq!(admin.request_logs(), 2);
    let accepting = FakeAdmin::default();
    assert!(send_request_log(&accepting, record(), &refusal).await);
    assert!(
        refusal.refusal().recovered().is_none(),
        "the success already cleared the refusal streak"
    );
}

#[tokio::test]
async fn records_skipped_during_the_pause_are_counted_until_the_console_accepts_again() {
    let refusing = FakeAdmin {
        request_log_refused: true,
        ..FakeAdmin::default()
    };
    let refusal = backoff();
    assert!(send_request_log(&refusing, record(), &refusal).await);
    for _ in 0..4 {
        assert!(!send_request_log(&refusing, record(), &refusal).await);
    }
    assert_eq!(
        refusal.refusal().recovered(),
        Some(crate::console_refusal::Recovery {
            dropped_while_paused: 4
        })
    );
}

#[tokio::test]
async fn a_success_lowers_the_pause_cap_to_five_minutes() {
    let accepting = FakeAdmin::default();
    let refusing = FakeAdmin {
        request_log_refused: true,
        ..FakeAdmin::default()
    };
    let refusal = delivery(RefusalBackoff::new(
        Duration::from_secs(600),
        Duration::from_secs(1800),
        Duration::from_secs(300),
    ));
    assert!(send_request_log(&accepting, record(), &refusal).await);
    assert!(send_request_log(&refusing, record(), &refusal).await);
    let now = std::time::Instant::now();
    assert!(refusal.refusal().is_paused(now + Duration::from_secs(290)));
    assert!(!refusal.refusal().is_paused(now + Duration::from_secs(301)));
}

fn enterprise_delivery() -> RequestLogDelivery {
    let delivery = backoff();
    assert!(!delivery.licence_changed(&licence(crate::admin::LicenseTier::Enterprise)));
    delivery
}

fn refusing() -> FakeAdmin {
    FakeAdmin {
        request_log_refused: true,
        ..FakeAdmin::default()
    }
}

#[tokio::test]
async fn records_made_during_the_pause_are_held_and_delivered_once_the_console_accepts() {
    let refusing = refusing();
    let held = enterprise_delivery();
    assert!(send_request_log(&refusing, record(), &held).await);
    assert_eq!(
        held.held(),
        0,
        "the record the licence refused is not recordable"
    );
    for _ in 0..3 {
        assert!(!send_request_log(&refusing, record(), &held).await);
    }
    assert_eq!(held.held(), 3);
    held.refusal().reset();
    let accepting = FakeAdmin::default();
    assert!(send_request_log(&accepting, record(), &held).await);
    assert_eq!(
        accepting.request_logs(),
        4,
        "the new record and the three held ones"
    );
    assert_eq!(held.held(), 0);
}

#[tokio::test]
async fn held_records_are_flushed_by_a_licence_change_without_new_traffic() {
    let refusing = refusing();
    let held = enterprise_delivery();
    assert!(send_request_log(&refusing, record(), &held).await);
    for _ in 0..2 {
        assert!(!send_request_log(&refusing, record(), &held).await);
    }
    assert!(held.licence_changed(&licence_in(
        crate::admin::LicenseTier::Enterprise,
        crate::admin::LicenseState::GracePeriod,
    )));
    assert!(!held.refusal().is_paused(std::time::Instant::now()));
    let accepting = FakeAdmin::default();
    held.flush_with(&accepting).await;
    assert_eq!(accepting.request_logs(), 2);
    assert_eq!(held.held(), 0);
}

#[tokio::test]
async fn records_made_on_the_community_licence_are_discarded_even_if_the_enterprise_licence_returns()
 {
    let refusing = refusing();
    let held = backoff();
    assert!(!held.licence_changed(&licence(crate::admin::LicenseTier::Community)));
    assert!(send_request_log(&refusing, record(), &held).await);
    for _ in 0..3 {
        assert!(!send_request_log(&refusing, record(), &held).await);
    }
    assert_eq!(held.held(), 0);
    assert_eq!(held.discarded(), 3);
    assert!(held.licence_changed(&licence(crate::admin::LicenseTier::Enterprise)));
    let accepting = FakeAdmin::default();
    held.flush_with(&accepting).await;
    assert_eq!(
        accepting.request_logs(),
        0,
        "nothing from the Community period is recorded"
    );
    assert!(send_request_log(&accepting, record(), &held).await);
    assert_eq!(accepting.request_logs(), 1, "new records flow at once");
}

#[tokio::test]
async fn records_are_not_held_before_the_gateway_has_seen_an_enterprise_licence() {
    let refusing = refusing();
    let held = backoff();
    assert!(send_request_log(&refusing, record(), &held).await);
    assert!(!send_request_log(&refusing, record(), &held).await);
    assert_eq!(held.held(), 0);
    assert_eq!(held.discarded(), 1);
}

#[tokio::test]
async fn a_flush_into_a_console_that_still_refuses_holds_the_rest_again() {
    let refusing = refusing();
    let held = enterprise_delivery();
    assert!(send_request_log(&refusing, record(), &held).await);
    for _ in 0..3 {
        assert!(!send_request_log(&refusing, record(), &held).await);
    }
    held.refusal().reset();
    held.flush_with(&refusing).await;
    assert_eq!(
        refusing.request_logs(),
        2,
        "one more refusal pauses delivery again"
    );
    assert_eq!(held.held(), 2);
}

#[tokio::test]
async fn the_held_queue_is_bounded_and_keeps_the_newest_records() {
    let refusing = refusing();
    let held = enterprise_delivery();
    assert!(send_request_log(&refusing, record(), &held).await);
    for _ in 0..(MAX_HELD_REQUEST_LOGS + 5) {
        send_request_log(&refusing, record(), &held).await;
    }
    assert_eq!(held.held(), MAX_HELD_REQUEST_LOGS);
    assert_eq!(held.overflowed(), 5);
}

#[tokio::test]
async fn held_records_are_discarded_when_the_gateway_sees_the_licence_drop_to_community() {
    let refusing = refusing();
    let held = enterprise_delivery();
    assert!(send_request_log(&refusing, record(), &held).await);
    for _ in 0..3 {
        assert!(!send_request_log(&refusing, record(), &held).await);
    }
    assert_eq!(held.held(), 3);
    assert!(held.licence_changed(&licence(crate::admin::LicenseTier::Community)));
    assert_eq!(held.held(), 0, "the downgrade clears the held queue");
    assert_eq!(held.discarded(), 3);
    assert!(held.licence_changed(&licence(crate::admin::LicenseTier::Enterprise)));
    let accepting = FakeAdmin::default();
    held.flush_with(&accepting).await;
    assert_eq!(
        accepting.request_logs(),
        0,
        "records produced before the gateway saw the downgrade are never delivered"
    );
}

#[tokio::test]
async fn a_record_tagged_with_an_earlier_enterprise_period_is_never_delivered() {
    let held = enterprise_delivery();
    let before_downgrade = held.enterprise_period();
    assert!(held.licence_changed(&licence(crate::admin::LicenseTier::Community)));
    assert!(held.licence_changed(&licence(crate::admin::LicenseTier::Enterprise)));
    assert_ne!(held.enterprise_period(), before_downgrade);
    held.hold_in_period(record(), before_downgrade);
    held.hold_in_period(record(), held.enterprise_period());
    let accepting = FakeAdmin::default();
    held.flush_with(&accepting).await;
    assert_eq!(
        accepting.request_logs(),
        1,
        "only the record made in the current Enterprise period is delivered"
    );
    assert_eq!(held.discarded(), 1);
    assert_eq!(held.held(), 0);
}

#[tokio::test]
async fn a_change_between_enterprise_states_keeps_the_held_records() {
    let refusing = refusing();
    let held = enterprise_delivery();
    let period = held.enterprise_period();
    assert!(send_request_log(&refusing, record(), &held).await);
    assert!(!send_request_log(&refusing, record(), &held).await);
    assert!(held.licence_changed(&licence_in(
        crate::admin::LicenseTier::Enterprise,
        crate::admin::LicenseState::GracePeriod,
    )));
    assert_eq!(held.enterprise_period(), period);
    assert_eq!(held.held(), 1);
}

#[tokio::test]
async fn records_held_while_the_licence_is_community_are_never_kept() {
    let held = enterprise_delivery();
    assert!(held.licence_changed(&licence(crate::admin::LicenseTier::Community)));
    held.hold_in_period(record(), held.enterprise_period());
    let accepting = FakeAdmin::default();
    held.flush_with(&accepting).await;
    assert_eq!(accepting.request_logs(), 0);
    assert_eq!(held.held(), 0);
}
