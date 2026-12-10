use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock, PoisonError};

use ellmgate_engine_api::block::RefusalClass;
use ellmgate_engine_api::session::{PolicyHold, PolicyHoldReason};
use ellmgate_engine_api::timestamp::Timestamp;
use serde_json::{Value, json};

use crate::AppState;
use crate::tool_refusal::{DeniedRule, OrganisationBlock};

pub(crate) const POLICY_BLOCK_KEY: &str = "policyBlock";
pub(crate) const HOLD_FIELD: &str = "policyHold";
pub(crate) const DEFAULT_PER_TURN_LIMIT: u32 = 2;
pub(crate) const DEFAULT_PER_SESSION_LIMIT: u32 = 5;
const LIMIT_MIN: u32 = 1;
const LIMIT_MAX: u32 = 10;
const MAX_ANCESTORS: usize = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum BlockMode {
    EndTurn,
    Continue,
}

impl BlockMode {
    fn parse(value: &Value) -> Option<Self> {
        match value.as_str()? {
            "end_turn" => Some(Self::EndTurn),
            "continue" => Some(Self::Continue),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct BlockSettings {
    pub(crate) default: BlockMode,
    pub(crate) allow_policy_override: bool,
    pub(crate) per_turn_limit: u32,
    pub(crate) per_session_limit: u32,
}

fn limit(section: &Value, key: &str, fallback: u32) -> u32 {
    section
        .get(key)
        .and_then(Value::as_u64)
        .and_then(|value| u32::try_from(value).ok())
        .map_or(fallback, |value| value.clamp(LIMIT_MIN, LIMIT_MAX))
}

impl BlockSettings {
    pub(crate) const WITHOUT_CONSOLE_SETTINGS: Self = Self {
        default: BlockMode::EndTurn,
        allow_policy_override: false,
        per_turn_limit: DEFAULT_PER_TURN_LIMIT,
        per_session_limit: DEFAULT_PER_SESSION_LIMIT,
    };

    pub(crate) fn from_section(section: Option<&Value>) -> Self {
        let Some(section) = section.filter(|value| value.is_object()) else {
            return Self::WITHOUT_CONSOLE_SETTINGS;
        };
        Self {
            default: section
                .get("default")
                .and_then(BlockMode::parse)
                .unwrap_or(BlockMode::EndTurn),
            allow_policy_override: section
                .get("allowPolicyOverride")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            per_turn_limit: limit(section, "perTurnLimit", DEFAULT_PER_TURN_LIMIT),
            per_session_limit: limit(section, "perSessionLimit", DEFAULT_PER_SESSION_LIMIT),
        }
    }

    pub(crate) fn current() -> Self {
        Self::from_section(crate::config_get::managed_only_section(POLICY_BLOCK_KEY).as_ref())
    }
}

fn is_managed_deny(rule: &Value) -> bool {
    rule.get("managed").and_then(Value::as_bool) == Some(true)
        && rule.get("action").and_then(Value::as_str) == Some("deny")
}

fn text<'a>(rule: &'a Value, key: &str) -> &'a str {
    rule.get(key).and_then(Value::as_str).unwrap_or("*")
}

fn covers(rule: &Value, denied: &DeniedRule) -> bool {
    let permission = crate::capability::canonical_permission(text(rule, "permission"));
    let denied_permission = crate::capability::canonical_permission(&denied.permission);
    crate::permission::wildcard_match(&denied_permission, &permission)
        && crate::permission::wildcard_match(&denied.pattern, text(rule, "pattern"))
}

pub(crate) fn mode_for(
    settings: &BlockSettings,
    block: &OrganisationBlock,
    ruleset: &[Value],
) -> BlockMode {
    if block.class == RefusalClass::ElevatedExecution {
        return BlockMode::EndTurn;
    }
    if !settings.allow_policy_override {
        return settings.default;
    }
    let Some(denied) = &block.rule else {
        return settings.default;
    };
    let modes: Vec<BlockMode> = ruleset
        .iter()
        .filter(|rule| is_managed_deny(rule))
        .filter(|rule| covers(rule, denied))
        .map(|rule| rule.get("onBlock").cloned().unwrap_or(Value::Null))
        .chain(crate::capability::controls::on_block_for(
            &denied.permission,
        ))
        .map(|mode| BlockMode::parse(&mode).unwrap_or(settings.default))
        .collect();
    if modes.is_empty() {
        settings.default
    } else if modes.contains(&BlockMode::EndTurn) {
        BlockMode::EndTurn
    } else {
        BlockMode::Continue
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct TurnEnd {
    pub(crate) reason: PolicyHoldReason,
    pub(crate) class: RefusalClass,
}

impl TurnEnd {
    pub(crate) fn finish_reason(self) -> &'static str {
        match self.reason {
            PolicyHoldReason::PolicyBlocked => "policy_blocked",
            PolicyHoldReason::PolicyBlockLimit | PolicyHoldReason::SessionLimit => {
                "policy_block_limit"
            }
        }
    }

    pub(crate) fn hold(self, at_ms: u64) -> PolicyHold {
        PolicyHold {
            class: self.class,
            held_at: Timestamp::from_millis(at_ms),
            reason: self.reason,
            acknowledgement_required: self.reason == PolicyHoldReason::SessionLimit,
        }
    }
}

fn observed() -> &'static Mutex<HashMap<String, Vec<OrganisationBlock>>> {
    static OBSERVED: OnceLock<Mutex<HashMap<String, Vec<OrganisationBlock>>>> = OnceLock::new();
    OBSERVED.get_or_init(|| Mutex::new(HashMap::new()))
}

fn inherited() -> &'static Mutex<HashMap<String, TurnEnd>> {
    static INHERITED: OnceLock<Mutex<HashMap<String, TurnEnd>>> = OnceLock::new();
    INHERITED.get_or_init(|| Mutex::new(HashMap::new()))
}

fn session_blocks() -> &'static Mutex<HashMap<String, u32>> {
    static BLOCKS: OnceLock<Mutex<HashMap<String, u32>>> = OnceLock::new();
    BLOCKS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn observe_result(session_id: &str, result: &anyhow::Result<crate::tools::ToolResult>) {
    let Err(error) = result else {
        return;
    };
    let Some(block) = crate::tool_refusal::organisation_block_of(error) else {
        return;
    };
    observed()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .entry(session_id.to_string())
        .or_default()
        .push(block);
}

fn drain_observed(session_id: &str) -> Vec<OrganisationBlock> {
    observed()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .remove(session_id)
        .unwrap_or_default()
}

fn take_inherited(session_id: &str) -> Option<TurnEnd> {
    inherited()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .remove(session_id)
}

fn add_session_block(counted_session: &str) -> u32 {
    let mut guard = session_blocks()
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    let count = guard.entry(counted_session.to_string()).or_insert(0);
    *count = count.saturating_add(1);
    *count
}

#[cfg(test)]
pub(crate) fn session_block_count(counted_session: &str) -> u32 {
    session_blocks()
        .lock()
        .map(|guard| guard.get(counted_session).copied().unwrap_or(0))
        .unwrap_or(0)
}

fn reset_session_blocks(counted_session: &str) {
    session_blocks()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .remove(counted_session);
}

pub(crate) struct TurnBlocks<'a> {
    settings: BlockSettings,
    directory: &'a str,
    session_id: &'a str,
    counted_session: String,
    in_turn: u32,
    ended: Option<TurnEnd>,
}

impl<'a> TurnBlocks<'a> {
    pub(crate) fn begin(
        settings: BlockSettings,
        directory: &'a str,
        session_id: &'a str,
        counted_session: String,
    ) -> Self {
        drain_observed(session_id);
        take_inherited(session_id);
        Self {
            settings,
            directory,
            session_id,
            counted_session,
            in_turn: 0,
            ended: None,
        }
    }

    pub(crate) fn ended(&self) -> Option<TurnEnd> {
        self.ended
    }

    pub(crate) fn absorb(&mut self, ruleset: &[Value]) -> Option<TurnEnd> {
        for block in drain_observed(self.session_id) {
            let mode = mode_for(&self.settings, &block, ruleset);
            self.observe(&block, mode);
        }
        if self.ended.is_none() {
            self.ended = take_inherited(self.session_id);
        }
        self.ended
    }

    pub(crate) fn observe(
        &mut self,
        block: &OrganisationBlock,
        mode: BlockMode,
    ) -> Option<TurnEnd> {
        self.in_turn = self.in_turn.saturating_add(1);
        let in_session = add_session_block(&self.counted_session);
        let reached_session_limit = in_session >= self.settings.per_session_limit;
        if reached_session_limit {
            publish_repeated_block(
                self.directory,
                self.session_id,
                block.class,
                in_session,
                self.settings.per_session_limit,
            );
        }
        let reason = if reached_session_limit {
            Some(PolicyHoldReason::SessionLimit)
        } else if mode == BlockMode::EndTurn {
            Some(PolicyHoldReason::PolicyBlocked)
        } else if self.in_turn >= self.settings.per_turn_limit {
            Some(PolicyHoldReason::PolicyBlockLimit)
        } else {
            None
        };
        if self.ended.is_none() {
            self.ended = reason.map(|reason| TurnEnd {
                reason,
                class: block.class,
            });
        }
        self.ended
    }
}

fn publish_repeated_block(
    directory: &str,
    session_id: &str,
    class: RefusalClass,
    blocks: u32,
    limit: u32,
) {
    tracing::warn!(
        session_id,
        class = class.as_str(),
        blocks,
        limit,
        "the organisation policy blocked this session repeatedly and it is now on hold"
    );
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::PolicyRepeatedBlock,
        json!({
            "sessionId": session_id,
            "class": class.as_str(),
            "blocks": blocks,
            "limit": limit,
        }),
    );
}

fn parent_of(state: &AppState, directory: &str, session_id: &str) -> Option<String> {
    crate::session::session_record(state, directory, session_id)?
        .get("parentId")
        .and_then(Value::as_str)
        .filter(|parent| !parent.is_empty() && *parent != session_id)
        .map(str::to_string)
}

pub(crate) fn root_session(state: &AppState, directory: &str, session_id: &str) -> String {
    let mut seen = HashSet::new();
    let mut current = session_id.to_string();
    while seen.len() < MAX_ANCESTORS && seen.insert(current.clone()) {
        match parent_of(state, directory, &current) {
            Some(parent) => current = parent,
            None => break,
        }
    }
    current
}

fn hold_record(hold: &PolicyHold) -> Value {
    json!({
        "class": hold.class.as_str(),
        "at": hold.held_at.as_millis(),
        "reason": hold.reason.as_str(),
        "acknowledgementRequired": hold.acknowledgement_required,
    })
}

pub(crate) fn hold_of(record: &Value) -> Option<PolicyHold> {
    hold_from(record.get(HOLD_FIELD)?)
}

pub(crate) fn hold_from(hold: &Value) -> Option<PolicyHold> {
    Some(PolicyHold {
        class: RefusalClass::from_name(hold.get("class")?.as_str()?)?,
        held_at: Timestamp::from_millis(hold.get("at")?.as_u64()?),
        reason: PolicyHoldReason::from_name(hold.get("reason")?.as_str()?)?,
        acknowledgement_required: hold
            .get("acknowledgementRequired")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    })
}

fn publish_changed(directory: &str, session: &Value) {
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::SessionChanged,
        json!({ "info": session }),
    );
}

fn write_hold(
    state: &AppState,
    directory: &str,
    session_id: &str,
    hold: Option<&PolicyHold>,
) -> Option<Value> {
    let mut changed = false;
    let updated = crate::session::modify_session(state, directory, session_id, &mut |session| {
        let Some(map) = session.as_object_mut() else {
            changed = false;
            return false;
        };
        changed = match hold {
            Some(hold) => {
                map.insert(String::from(HOLD_FIELD), hold_record(hold));
                true
            }
            None => map.remove(HOLD_FIELD).is_some(),
        };
        changed
    });
    if changed && let Some(session) = &updated {
        publish_changed(directory, session);
    }
    updated.filter(|_| changed)
}

pub(crate) fn finish(
    state: &AppState,
    directory: &str,
    session_id: &str,
    message_id: &str,
    end: TurnEnd,
) {
    let hold = end.hold(crate::clock::now_ms());
    write_hold(state, directory, session_id, Some(&hold));
    crate::denial_tracker::note_turn_ended_by_policy(session_id);
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::PolicyBlocked,
        json!({
            "sessionId": session_id,
            "messageId": message_id,
            "hold": hold_record(&hold),
        }),
    );
    tracing::info!(
        session_id,
        reason = end.reason.as_str(),
        class = end.class.as_str(),
        "the turn ended because the organisation policy blocked an action"
    );
    if let Some(parent) = parent_of(state, directory, session_id) {
        inherited()
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(parent, end);
    }
}

pub(crate) fn begin_turn(state: &AppState, directory: &str, session_id: &str) {
    crate::denial_tracker::begin_turn(session_id);
    let held = crate::session::session_record(state, directory, session_id)
        .as_ref()
        .and_then(hold_of);
    let elevated_hold_stands = |hold: &PolicyHold| {
        hold.class == RefusalClass::ElevatedExecution && crate::elevated_execution::refuses_now()
    };
    if held.is_some_and(|hold| !hold.acknowledgement_required && !elevated_hold_stands(&hold)) {
        write_hold(state, directory, session_id, None);
    }
}

pub(crate) fn acknowledgement_pending(state: &AppState, directory: &str, session_id: &str) -> bool {
    crate::session::session_record(state, directory, session_id)
        .as_ref()
        .and_then(hold_of)
        .is_some_and(|hold| hold.acknowledgement_required)
}

pub(crate) fn acknowledge(state: &AppState, directory: &str, session_id: &str) {
    let counted = root_session(state, directory, session_id);
    reset_session_blocks(&counted);
    reset_session_blocks(session_id);
    write_hold(state, directory, session_id, None);
    tracing::info!(session_id, "the person acknowledged the policy hold");
}

pub(crate) fn forget_session(session_id: &str) {
    drain_observed(session_id);
    take_inherited(session_id);
    reset_session_blocks(session_id);
}

#[cfg(test)]
pub(crate) fn holds_state_for_test(session_id: &str) -> bool {
    observed()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .contains_key(session_id)
        || inherited()
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .contains_key(session_id)
        || session_blocks()
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .contains_key(session_id)
}

#[cfg(test)]
pub(crate) fn seed_for_test(session_id: &str) {
    add_session_block(session_id);
}

#[cfg(test)]
pub(crate) fn hand_to_parent_for_test(parent: &str, end: TurnEnd) {
    inherited()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .insert(parent.to_string(), end);
}

#[cfg(test)]
pub(crate) fn reset_for_test(session_id: &str) {
    forget_session(session_id);
}

#[cfg(test)]
#[path = "policy_block_tests.rs"]
mod tests;
