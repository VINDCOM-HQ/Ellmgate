use super::*;

fn refusal(class: &str, on_block: Option<PolicyOnBlock>) -> ToolPolicyRefusal {
    ToolPolicyRefusal {
        tool_name: String::from("webfetch"),
        server_name: String::from("Ellmgate"),
        refusal_class: class.to_string(),
        on_block,
    }
}

fn settings(default: PolicyOnBlock, allow_policy_override: bool) -> PolicyBlockSettings {
    PolicyBlockSettings {
        default,
        allow_policy_override,
        per_turn_limit: 2,
        per_session_limit: 5,
    }
}

fn reason_of(end: Option<TurnPolicyEnd>) -> Option<PolicyHoldReason> {
    end.map(|end| end.reason)
}

#[test]
fn end_the_turn_stops_at_the_first_block_with_its_class() {
    let mut turn = PolicyBlockTurn::new(settings(PolicyOnBlock::EndTurn, false));
    let blocked = refusal("network_outbound", None);
    let ended = turn.observe(&[&blocked], Some(1)).expect("ended");
    assert_eq!(ended.reason, PolicyHoldReason::PolicyBlocked);
    assert_eq!(ended.finish_reason(), POLICY_BLOCKED_FINISH);
    assert_eq!(ended.refusal_class(), "network_outbound");
    assert_eq!(ended.tool_name, "webfetch");
    assert_eq!(ended.server_name, "Ellmgate");
    assert_eq!(ended.repeated, None);
}

#[test]
fn continue_lets_the_model_go_on_until_the_per_turn_limit() {
    let mut turn = PolicyBlockTurn::new(settings(PolicyOnBlock::Continue, false));
    let blocked = refusal("tool", None);
    assert_eq!(turn.observe(&[&blocked], Some(1)), None);
    let ended = turn.observe(&[&blocked], Some(2)).expect("limit");
    assert_eq!(ended.reason, PolicyHoldReason::PolicyBlockLimit);
    assert_eq!(ended.finish_reason(), POLICY_BLOCK_LIMIT_FINISH);
    assert_eq!(ended.refusal_class(), "tool");
}

#[test]
fn the_per_session_limit_holds_the_session_in_either_mode() {
    for default in [PolicyOnBlock::Continue, PolicyOnBlock::EndTurn] {
        let mut turn = PolicyBlockTurn::new(settings(default, false));
        let blocked = refusal("tool", None);
        let ended = turn.observe(&[&blocked], Some(5)).expect("session limit");
        assert_eq!(ended.reason, PolicyHoldReason::SessionLimit);
        assert_eq!(ended.finish_reason(), POLICY_BLOCK_LIMIT_FINISH);
        assert_eq!(
            ended.repeated,
            Some(RepeatedBlocks {
                blocks: 5,
                limit: 5
            })
        );
    }
}

#[test]
fn only_a_session_limit_hold_needs_acknowledging() {
    let at = chrono::DateTime::from_timestamp(1_765_275_300, 0).expect("time");
    let end = |reason| TurnPolicyEnd {
        reason,
        refusal_class: String::from("network_outbound"),
        tool_name: String::from("webfetch"),
        server_name: String::from("Ellmgate"),
        repeated: None,
    };
    let held = end(PolicyHoldReason::SessionLimit).hold(at);
    assert!(held.acknowledgement_required);
    assert_eq!(held.class, "network_outbound");
    assert_eq!(held.held_at, at);
    for reason in [
        PolicyHoldReason::PolicyBlocked,
        PolicyHoldReason::PolicyBlockLimit,
    ] {
        assert!(!end(reason).hold(at).acknowledgement_required);
    }
}

#[test]
fn a_hold_is_stamped_to_the_millisecond_as_the_session_stores_it() {
    let precise = chrono::DateTime::from_timestamp(1_765_275_300, 123_456_789).expect("time");
    let end = TurnPolicyEnd {
        reason: PolicyHoldReason::SessionLimit,
        refusal_class: String::from("tool"),
        tool_name: String::from("webfetch"),
        server_name: String::from("Ellmgate"),
        repeated: None,
    };
    assert_eq!(
        end.hold(precise).held_at.timestamp_subsec_nanos(),
        123_000_000
    );
}

#[test]
fn a_hold_carries_only_a_contract_class_never_a_rule_or_pattern() {
    let at = chrono::DateTime::from_timestamp(1_765_275_300, 0).expect("time");
    let leaked = TurnPolicyEnd {
        reason: PolicyHoldReason::PolicyBlocked,
        refusal_class: String::from("rule:deny-curl-evil.example"),
        tool_name: String::from("webfetch"),
        server_name: String::from("Ellmgate"),
        repeated: None,
    };
    assert_eq!(leaked.hold(at).class, "tool");
}

#[test]
fn a_policy_choice_counts_only_when_overrides_are_allowed() {
    let ending = refusal("tool", Some(PolicyOnBlock::EndTurn));
    let mut locked = PolicyBlockTurn::new(settings(PolicyOnBlock::Continue, false));
    assert_eq!(locked.observe(&[&ending], None), None);
    let mut open = PolicyBlockTurn::new(settings(PolicyOnBlock::Continue, true));
    assert_eq!(
        reason_of(open.observe(&[&ending], None)),
        Some(PolicyHoldReason::PolicyBlocked)
    );
    let continuing = refusal("tool", Some(PolicyOnBlock::Continue));
    let mut defaulted_end = PolicyBlockTurn::new(settings(PolicyOnBlock::EndTurn, true));
    assert_eq!(defaulted_end.observe(&[&continuing], Some(1)), None);
}

#[test]
fn every_block_in_a_batch_counts_and_end_the_turn_wins() {
    let mut turn = PolicyBlockTurn::new(settings(PolicyOnBlock::Continue, true));
    let first = refusal("network_outbound", Some(PolicyOnBlock::Continue));
    let second = refusal("tool", Some(PolicyOnBlock::EndTurn));
    let ended = turn.observe(&[&first, &second], None).expect("ended");
    assert_eq!(ended.reason, PolicyHoldReason::PolicyBlocked);
    assert_eq!(ended.refusal_class(), "network_outbound");
    let mut counting = PolicyBlockTurn::new(settings(PolicyOnBlock::Continue, false));
    assert!(counting.observe(&[&first, &first], None).is_some());
}

#[test]
fn no_block_changes_nothing_and_limits_are_clamped() {
    let mut turn = PolicyBlockTurn::new(PolicyBlockSettings {
        default: PolicyOnBlock::Continue,
        allow_policy_override: false,
        per_turn_limit: 0,
        per_session_limit: 99,
    });
    assert_eq!(turn.observe(&[], Some(50)), None);
    let blocked = refusal("tool", None);
    assert_eq!(
        reason_of(turn.observe(&[&blocked], Some(1))),
        Some(PolicyHoldReason::PolicyBlockLimit)
    );
    let mut clamped_session = PolicyBlockTurn::new(PolicyBlockSettings {
        default: PolicyOnBlock::Continue,
        allow_policy_override: false,
        per_turn_limit: 10,
        per_session_limit: 99,
    });
    let ended = clamped_session
        .observe(&[&blocked], Some(10))
        .expect("clamped session limit");
    assert_eq!(
        ended.repeated,
        Some(RepeatedBlocks {
            blocks: 10,
            limit: 10
        })
    );
}

async fn redis_conn() -> Option<ConnectionManager> {
    let url = std::env::var("GATEWAY_TEST_REDIS_URL").ok()?;
    let client = redis::Client::open(url).ok()?;
    tokio::time::timeout(
        std::time::Duration::from_secs(5),
        ConnectionManager::new(client),
    )
    .await
    .ok()?
    .ok()
}

#[tokio::test]
async fn the_session_count_adds_up_per_tenant_and_session_and_resets_on_acknowledgement() {
    let Some(redis) = redis_conn().await else {
        eprintln!("skipping: no Redis (set GATEWAY_TEST_REDIS_URL)");
        return;
    };
    let tenant = TenantId::new(Uuid::new_v4());
    let other_tenant = TenantId::new(Uuid::new_v4());
    let session = Uuid::new_v4();
    assert_eq!(
        count_session_blocks(&redis, tenant, session, 2).await,
        Some(2)
    );
    assert_eq!(
        count_session_blocks(&redis, tenant, session, 1).await,
        Some(3)
    );
    assert_eq!(
        count_session_blocks(&redis, other_tenant, session, 1).await,
        Some(1)
    );
    assert_eq!(
        count_session_blocks(&redis, tenant, Uuid::new_v4(), 1).await,
        Some(1)
    );
    assert!(reset_session_blocks(&redis, tenant, session).await);
    assert_eq!(
        count_session_blocks(&redis, tenant, session, 1).await,
        Some(1)
    );
    assert_eq!(
        count_session_blocks(&redis, other_tenant, session, 1).await,
        Some(2)
    );
    assert!(reset_session_blocks(&redis, tenant, session).await);
    assert!(reset_session_blocks(&redis, other_tenant, session).await);
}

#[test]
fn a_session_count_that_cannot_be_kept_is_counted_and_reported_at_most_once_a_window() {
    let signal = CountUnavailable::new();
    let before = crate::operational_metrics::POLICY_BLOCK_COUNT_UNAVAILABLE
        .load(std::sync::atomic::Ordering::Relaxed);
    assert!(signal.observe(1_000));
    assert!(!signal.observe(1_001));
    assert!(!signal.observe(1_000 + COUNT_UNAVAILABLE_REPORT_SECS - 1));
    assert!(signal.observe(1_000 + COUNT_UNAVAILABLE_REPORT_SECS));
    let after = crate::operational_metrics::POLICY_BLOCK_COUNT_UNAVAILABLE
        .load(std::sync::atomic::Ordering::Relaxed);
    assert!(after >= before + 4);
    assert!(
        crate::operational_metrics::render()
            .contains("gateway_policy_block_count_unavailable_total")
    );
}

#[tokio::test]
async fn a_count_redis_cannot_keep_is_reported_for_the_audit_once_a_window() {
    let Some(redis) = redis_conn().await else {
        eprintln!("skipping: no Redis (set GATEWAY_TEST_REDIS_URL)");
        return;
    };
    let tenant = TenantId::new(Uuid::new_v4());
    let session = Uuid::new_v4();
    let mut conn = redis.clone();
    let planted: redis::RedisResult<i64> = redis::cmd("LPUSH")
        .arg(session_key(tenant, session))
        .arg("not a counter")
        .query_async(&mut conn)
        .await;
    assert!(planted.is_ok());
    let signal = CountUnavailable::new();
    assert_eq!(
        count_session_blocks_with(&redis, tenant, session, 1, &signal).await,
        Err(CountFailure { report: true })
    );
    assert_eq!(
        count_session_blocks_with(&redis, tenant, session, 1, &signal).await,
        Err(CountFailure { report: false })
    );
    assert!(reset_session_blocks(&redis, tenant, session).await);
}

#[test]
fn an_unavailable_block_counter_is_audited_without_a_tool_server_or_class() {
    let authed = crate::auth_context::AuthContext::for_test(
        TenantId::new(Uuid::new_v4()),
        crate::ids::UserId::new(Uuid::new_v4()),
    );
    let session = Uuid::new_v4();
    let event = crate::tool_approval::audit::block_count_unavailable_event(
        &authed,
        Uuid::new_v4(),
        Some(session),
    );
    assert_eq!(
        event.action,
        "gateway.tool_approval.block_count_unavailable"
    );
    assert_eq!(event.session_id, Some(session));
    assert_eq!(event.tool_name, None);
    assert_eq!(event.server_name, None);
    assert_eq!(event.refusal_class, None);
    assert_eq!((event.blocks, event.block_limit), (None, None));
    let schema =
        include_str!("../../platform-core/test/fixtures/internal-api/console-gateway.schema.json");
    assert!(schema.contains("\"gateway.tool_approval.block_count_unavailable\""));
}

#[test]
fn the_tool_loop_audits_a_reported_count_failure() {
    let source = include_str!("agent_tools.rs");
    let counting = source
        .split("pub(crate) async fn count_session_policy_blocks(")
        .nth(1)
        .and_then(|body| body.split("\n    }\n").next())
        .expect("count_session_policy_blocks")
        .split_whitespace()
        .collect::<String>();
    assert!(counting.contains("count_session_blocks_outcome("));
    assert!(counting.contains("block_count_unavailable_event("));
    assert!(counting.contains(".post_tool_approval_audit("));
}
