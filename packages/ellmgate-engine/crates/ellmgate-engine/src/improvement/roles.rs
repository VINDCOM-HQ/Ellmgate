use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::AppState;
use crate::gateway::GatewayEvent;

const PROPOSER: &str = include_str!("../../assets/prompts/improvement/proposer.txt");
const COMPOSER: &str = include_str!("../../assets/prompts/improvement/composer.txt");
const SELECTOR: &str = include_str!("../../assets/prompts/improvement/selector.txt");
pub(crate) const ROLE_MAX_TOKENS: u32 = 4000;
const REFLECTOR: &str = include_str!("../../assets/prompts/improvement/reflector.txt");

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Role {
    Proposer,
    Composer,
    Selector,
    Reflector,
}

impl Role {
    pub(crate) fn instructions(self) -> &'static str {
        match self {
            Self::Proposer => PROPOSER,
            Self::Composer => COMPOSER,
            Self::Selector => SELECTOR,
            Self::Reflector => REFLECTOR,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct RoleReply {
    pub text: String,
    pub cost_usd: f64,
    pub tokens: Value,
}

pub(crate) struct Caller<'a> {
    pub state: &'a AppState,
    pub directory: &'a str,
    pub ledger: &'a str,
    pub agent: &'a str,
    pub model: &'a (String, String),
    pub abort: &'a CancellationToken,
    pub budget: &'a CancellationToken,
}

fn request(caller: &Caller<'_>, gateway_session: &str, role: Role, input: &str) -> Value {
    let (provider_id, model_id) = caller.model;
    let mut body = json!({
        "sessionId": gateway_session,
        "model": model_id,
        "maxTokens": ROLE_MAX_TOKENS,
        "messages": [
            { "role": "system", "content": role.instructions() },
            { "role": "user", "content": input },
        ],
    });
    if let Value::Object(map) = &mut body {
        if !provider_id.is_empty() {
            map.insert(String::from("providerId"), json!(provider_id));
        }
        if let Some(persona) = crate::gateway_persona::for_agent(caller.agent) {
            map.insert(
                String::from(crate::gateway_persona::PERSONA_NAME_FIELD),
                json!(persona),
            );
        }
    }
    body
}

fn refused(reason: &str) -> anyhow::Error {
    anyhow::anyhow!("the improvement role call was refused: {reason}")
}

fn zero_tokens() -> Value {
    json!({ "input": 0, "output": 0, "reasoning": 0, "cache": { "read": 0, "write": 0 } })
}

pub(crate) async fn collected(
    mut events: mpsc::Receiver<GatewayEvent>,
    cost_table: &Value,
) -> (RoleReply, Option<anyhow::Error>) {
    let mut reply = RoleReply {
        tokens: zero_tokens(),
        ..RoleReply::default()
    };
    while let Some(event) = events.recv().await {
        let failure = match event {
            GatewayEvent::Delta(text) => {
                reply.text.push_str(&text);
                None
            }
            GatewayEvent::Usage(usage) => {
                reply.tokens = crate::prompt::usage_tokens(&usage);
                reply.cost_usd = crate::prompt::compute_cost(cost_table, &reply.tokens);
                None
            }
            GatewayEvent::Error(failure) => Some(refused(&failure.message)),
            GatewayEvent::UsageDenied(_) | GatewayEvent::Refused(_) => {
                Some(refused("the gateway refused it"))
            }
            GatewayEvent::Unauthorized(_) => Some(refused("sign-in is needed")),
            GatewayEvent::Done(_) => break,
            _ => None,
        };
        if failure.is_some() {
            return (reply, failure);
        }
    }
    (reply, None)
}

fn record_cost(caller: &Caller<'_>, reply: &RoleReply) {
    let (provider_id, model_id) = caller.model;
    let message_id = crate::id_mint::mint_string(crate::id_mint::EidKind::Message);
    let now = crate::clock::now_ms();
    crate::session::update_message(
        caller.state,
        caller.directory,
        &json!({
            "id": message_id,
            "sessionId": caller.ledger,
            "role": "assistant",
            "agent": caller.agent,
            "mode": caller.agent,
            "cost": reply.cost_usd,
            "tokens": reply.tokens,
            "modelId": model_id,
            "providerId": provider_id,
            "finish": "stop",
            "time": { "created": now, "completed": now },
        }),
    );
    crate::session::update_part(
        caller.state,
        caller.directory,
        &json!({
            "id": crate::id_mint::mint_string(crate::id_mint::EidKind::Block),
            "messageId": message_id,
            "sessionId": caller.ledger,
            "type": "step-finish",
            "reason": "stop",
            "tokens": reply.tokens,
            "cost": reply.cost_usd,
        }),
        None,
    );
}

pub(crate) struct RoleOutcome {
    pub reply: RoleReply,
    pub error: Option<anyhow::Error>,
}

fn stopped_early(error: anyhow::Error) -> RoleOutcome {
    RoleOutcome {
        reply: RoleReply::default(),
        error: Some(error),
    }
}

pub(crate) async fn call(caller: &Caller<'_>, role: Role, input: &str) -> RoleOutcome {
    let endpoint = match crate::gateway::resolve_endpoint() {
        Ok(endpoint) => endpoint,
        Err(error) => return stopped_early(error),
    };
    let Ok(principal) = crate::runtime_auth::gateway_principal(&caller.state.storage) else {
        return stopped_early(refused("sign-in is needed"));
    };
    let gateway_session = crate::id_mint::gateway_session_id(&principal, caller.ledger);
    let body = request(caller, &gateway_session, role, input);
    let cost_table =
        crate::providers::model_cost(caller.directory, &caller.model.0, &caller.model.1);
    let (tx, rx) = mpsc::channel(256);
    let client = caller.state.client.clone();
    let stop = caller.abort.clone();
    let budget = caller.budget.clone();
    let stream = tokio::spawn(async move {
        tokio::select! {
            biased;
            () = stop.cancelled() => {}
            () = budget.cancelled() => {}
            _ = crate::gateway::stream_turn(&client, &endpoint.base_url, &endpoint.token, &body, tx) => {}
        }
    });
    let (reply, error) = collected(rx, &cost_table).await;
    stream.abort();
    record_cost(caller, &reply);
    crate::run_usage::settle(caller.state, caller.directory, caller.ledger).await;
    let stopped = caller.abort.is_cancelled() || caller.budget.is_cancelled();
    let error =
        error.or_else(|| stopped.then(|| anyhow::anyhow!("the improvement role call was stopped")));
    RoleOutcome { reply, error }
}

#[cfg(test)]
#[path = "roles_tests.rs"]
mod tests;
