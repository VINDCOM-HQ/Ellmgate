use std::sync::Arc;
use std::time::Instant;

use futures::StreamExt;
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::admin::{
    AdminClient, AgentTaskPlan, AgentTaskResolutionRequest, AuditOutcome, ModelInfo,
};
use crate::auth_context::AuthContext;
use crate::content_dlp::ContentScanner;
use crate::error::{GatewayError, Result};
use crate::providers::{
    ChatEvent, ChatMessage, ChatRequest, MessageRole, ProviderError, ProviderRegistry,
};
use crate::routes::chat::CallerMeta;
use crate::routes::chat::model_availability::{
    RefusalContext, RequestedModel, entitled_model_or_refuse,
};
use crate::routes::chat::request_log::{
    self, RequestLogResult, RequestLogScope, RequestLogSurface,
};
use crate::routes::chat::turn_denial_audit::{TurnDenialAudit, evaluate_turn_policy_audited};
use gateway_core::usage_meter::{AuxiliaryCall, AuxiliaryReservation, MeteredUsage};

pub(crate) const SUBAGENT_MAX_TOKENS: u32 = 8192;
pub(crate) const SUBAGENT_UNAVAILABLE_MESSAGE: &str = "Sub-agent tasks are not available in this conversation because the gateway cannot apply its model controls to them.";
pub(crate) const SUBAGENT_FAILED_MESSAGE: &str = "Sub-agent task failed";
pub(crate) const SUBAGENT_EMPTY_MESSAGE: &str = "Sub-agent returned an empty response";
pub(crate) const SUBAGENT_ERROR_CODE: &str = "subagent_task_failed";
pub(crate) const MAX_PARALLEL_TASKS: usize = 4;
pub(crate) const MAX_TASKS_PER_TURN: u32 = 16;
pub(crate) const SUBAGENT_TOO_MANY_AT_ONCE_MESSAGE: &str =
    "Too many sub-agent tasks were started at once. Run at most 4 at a time.";
pub(crate) const SUBAGENT_TURN_LIMIT_MESSAGE: &str =
    "This turn has started as many sub-agent tasks as it may. Finish with what you have.";

#[derive(Debug)]
pub(crate) struct TaskCallBudget {
    running: Arc<tokio::sync::Semaphore>,
    started: std::sync::atomic::AtomicU32,
}

impl Default for TaskCallBudget {
    fn default() -> Self {
        Self::new()
    }
}

impl TaskCallBudget {
    #[must_use]
    pub(crate) fn new() -> Self {
        Self {
            running: Arc::new(tokio::sync::Semaphore::new(MAX_PARALLEL_TASKS)),
            started: std::sync::atomic::AtomicU32::new(0),
        }
    }

    pub(crate) fn admit(&self) -> Result<tokio::sync::OwnedSemaphorePermit> {
        let permit = Arc::clone(&self.running).try_acquire_owned().map_err(|_| {
            GatewayError::Internal(anyhow::anyhow!(SUBAGENT_TOO_MANY_AT_ONCE_MESSAGE))
        })?;
        let admitted = self
            .started
            .fetch_update(
                std::sync::atomic::Ordering::Relaxed,
                std::sync::atomic::Ordering::Relaxed,
                |started| (started < MAX_TASKS_PER_TURN).then_some(started + 1),
            )
            .is_ok();
        if !admitted {
            return Err(GatewayError::Internal(anyhow::anyhow!(
                SUBAGENT_TURN_LIMIT_MESSAGE
            )));
        }
        Ok(permit)
    }
}

#[derive(Clone)]
pub(crate) struct SubagentModelScope {
    pub providers: Arc<ProviderRegistry>,
    pub content_scanner: Option<Arc<dyn ContentScanner>>,
    pub selected: ModelInfo,
    pub session_id: Uuid,
    pub request_log_surface: RequestLogSurface,
    pub caller: CallerMeta,
    pub max_tokens: Option<u32>,
}

pub(crate) struct TaskCall<'a> {
    pub scope: Option<&'a SubagentModelScope>,
    pub admin: &'a Arc<dyn AdminClient>,
    pub auth: &'a AuthContext,
    pub persona_name: &'a str,
    pub arguments: &'a str,
}

struct SubagentTurn<'a> {
    scope: &'a SubagentModelScope,
    admin: &'a Arc<dyn AdminClient>,
    auth: &'a AuthContext,
    request_id: Uuid,
    started: Instant,
}

#[derive(Debug, Clone, Default)]
struct Relayed {
    text: String,
    usage: MeteredUsage,
    failed: bool,
}

#[derive(Debug, Default)]
struct StreamTally {
    relayed: std::sync::Mutex<Relayed>,
}

impl StreamTally {
    fn update(&self, change: impl FnOnce(&mut Relayed)) {
        let mut relayed = self
            .relayed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        change(&mut relayed);
    }

    fn snapshot(&self) -> Relayed {
        self.relayed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    fn cut_off(&self) -> Relayed {
        Relayed {
            failed: true,
            ..self.snapshot()
        }
    }
}

pub(crate) async fn run_task(
    call: TaskCall<'_>,
    delta_tx: mpsc::UnboundedSender<String>,
) -> Result<String> {
    let Some(scope) = call.scope else {
        return Err(unavailable());
    };
    let turn = SubagentTurn {
        scope,
        admin: call.admin,
        auth: call.auth,
        request_id: Uuid::now_v7(),
        started: Instant::now(),
    };
    let plan = call
        .admin
        .resolve_agent_task_plan(
            call.auth,
            &AgentTaskResolutionRequest {
                arguments: call.arguments,
                persona_name: call.persona_name,
                provider_id: &scope.selected.provider_id,
                model_id: &scope.selected.model_id,
            },
        )
        .await?;
    let selected = turn.entitled_model().await?;
    let messages = turn.screened_messages(plan).await?;
    turn.admit(&selected, &messages).await?;
    let request = subagent_request(&selected, messages, scope.max_tokens);
    turn.dispatch(&selected, &request, &delta_tx).await
}

fn unavailable() -> GatewayError {
    GatewayError::Internal(anyhow::anyhow!(SUBAGENT_UNAVAILABLE_MESSAGE))
}

fn failed() -> GatewayError {
    GatewayError::Internal(anyhow::anyhow!(SUBAGENT_FAILED_MESSAGE))
}

pub(crate) fn subagent_request(
    selected: &ModelInfo,
    messages: Vec<ChatMessage>,
    max_tokens: Option<u32>,
) -> ChatRequest {
    ChatRequest {
        model: selected.model_id.clone(),
        messages,
        max_tokens: Some(max_tokens.unwrap_or(SUBAGENT_MAX_TOKENS)),
        tools: None,
        tool_choice: None,
        ..ChatRequest::default()
    }
}

fn last_user_content(messages: &[ChatMessage]) -> Option<&str> {
    messages
        .iter()
        .rev()
        .find(|message| message.role == MessageRole::User)
        .map(|message| message.content.as_str())
}

impl SubagentTurn<'_> {
    async fn entitled_model(&self) -> Result<ModelInfo> {
        entitled_model_or_refuse(
            &RefusalContext {
                admin: self.admin,
                authed: self.auth,
                providers: self.scope.providers.as_ref(),
                caller: &self.scope.caller,
                request_id: self.request_id,
                session_id: Some(self.scope.session_id),
                surface: self.scope.request_log_surface,
                started: self.started,
                wire_user_hash: None,
            },
            &RequestedModel {
                model: &self.scope.selected.model_id,
                provider_id: Some(&self.scope.selected.provider_id),
            },
        )
        .await
    }

    async fn screened_messages(&self, plan: AgentTaskPlan) -> Result<Vec<ChatMessage>> {
        let mut task = [ChatMessage::text(MessageRole::User, plan.user_content)];
        if let Some(scanner) = self.scope.content_scanner.as_ref() {
            let context = gateway_core::content_dlp::DlpScanContext::surface(
                gateway_core::content_dlp::DLP_SURFACE_CHAT_PROMPT,
            )
            .with_request(self.request_id)
            .with_session(self.scope.session_id);
            crate::content_dlp::scan_outbound_history(
                scanner.as_ref(),
                self.auth,
                &context,
                &mut task,
            )
            .await?;
        }
        let mut messages = Vec::with_capacity(3);
        if !plan.system_prompt.trim().is_empty() {
            messages.push(ChatMessage::text(MessageRole::System, plan.system_prompt));
        }
        messages.extend(task);
        crate::content_dlp::plant_canary(
            self.scope.content_scanner.as_deref(),
            self.auth,
            &mut messages,
        )
        .await?;
        Ok(messages)
    }

    async fn admit(&self, selected: &ModelInfo, messages: &[ChatMessage]) -> Result<()> {
        evaluate_turn_policy_audited(
            TurnDenialAudit {
                admin: self.admin,
                authed: self.auth,
                session_id: Some(self.scope.session_id),
                request_id: self.request_id,
                selected,
                caller: &self.scope.caller,
                wire_user_hash: None,
                surface: self.scope.request_log_surface,
                started: self.started,
            },
            last_user_content(messages),
        )
        .await
        .map(|_| ())
    }

    async fn dispatch(
        &self,
        selected: &ModelInfo,
        request: &ChatRequest,
        delta_tx: &mpsc::UnboundedSender<String>,
    ) -> Result<String> {
        let provider =
            self.scope
                .providers
                .get(&selected.provider_id)
                .ok_or(GatewayError::Refused(
                    gateway_core::service_refusal::PROVIDER_NOT_CONFIGURED,
                ))?;
        let credential = self
            .admin
            .fetch_model_credential(
                self.auth.tenant(),
                &selected.provider_id,
                &selected.model_id,
            )
            .await?;
        let reservation = gateway_core::usage_meter::reserve_auxiliary_usage(
            self.admin.as_ref(),
            self.auth,
            selected,
            Some(self.scope.session_id),
            request,
        )
        .await?;
        let tally = StreamTally::default();
        let attempt = gateway_core::provisional_usage::bounded_auxiliary_call(
            self.admin.as_ref(),
            &reservation.provisional,
            async {
                match provider.chat_stream(&credential, request.clone()).await {
                    Ok(stream) => {
                        relay_stream(stream, delta_tx, &tally).await;
                        Ok(())
                    }
                    Err(error) => Err(error),
                }
            },
        )
        .await;
        let relayed = match attempt {
            Some(Ok(())) => tally.snapshot(),
            Some(Err(error)) => return Err(self.unopened(selected, &reservation, &error).await),
            None => tally.cut_off(),
        };
        self.settle(selected, request, &relayed, &reservation)
            .await?;
        finished_text(relayed)
    }

    async fn unopened(
        &self,
        selected: &ModelInfo,
        reservation: &AuxiliaryReservation,
        error: &ProviderError,
    ) -> GatewayError {
        gateway_core::usage_meter::release_unopened_auxiliary_usage(
            self.admin.as_ref(),
            self.auth,
            reservation,
            error,
        )
        .await;
        self.record_request_log(selected, AuditOutcome::Error, (0, 0))
            .await;
        failed()
    }

    async fn settle(
        &self,
        selected: &ModelInfo,
        request: &ChatRequest,
        relayed: &Relayed,
        reservation: &AuxiliaryReservation,
    ) -> Result<()> {
        let call = AuxiliaryCall {
            authed: self.auth,
            model: selected,
            session_id: Some(self.scope.session_id),
            request,
            completion_chars: relayed.text.chars().count(),
            failed: relayed.failed,
            duration_ms: self.elapsed_ms(),
        };
        let tokens = gateway_core::usage_meter::auxiliary_usage_record(&call, &relayed.usage)
            .map_or((0, 0), |record| (record.input_tokens, record.output_tokens));
        gateway_core::usage_meter::record_reserved_auxiliary_usage(
            self.admin.as_ref(),
            &call,
            &relayed.usage,
            reservation,
        )
        .await?;
        let outcome = if relayed.failed {
            AuditOutcome::Error
        } else {
            AuditOutcome::Success
        };
        self.record_request_log(selected, outcome, tokens).await;
        Ok(())
    }

    async fn record_request_log(
        &self,
        selected: &ModelInfo,
        outcome: AuditOutcome,
        (prompt_tokens, completion_tokens): (u32, u32),
    ) {
        let surface = self.scope.request_log_surface;
        let (log_outcome, error_class) = request_log::map_buffered_outcome(outcome);
        let succeeded = matches!(outcome, AuditOutcome::Success);
        let (input_tokens, output_tokens) = if succeeded {
            crate::routes::chat::usage_cost_policy::token_fields_for_safe_request_log(
                &selected.provider_id,
                surface,
                prompt_tokens,
                completion_tokens,
            )
        } else {
            (None, None)
        };
        let record = request_log::build_safe_provider_request_log(
            RequestLogScope {
                authed: self.auth,
                selected,
                request_id: self.request_id,
                surface,
            },
            RequestLogResult {
                outcome: log_outcome,
                error_class,
                error_code: (!succeeded).then_some(SUBAGENT_ERROR_CODE),
                latency_ms: Some(self.elapsed_ms()),
                input_tokens,
                output_tokens,
            },
            None,
        );
        request_log::record_request_log_now(self.admin.as_ref(), record).await;
    }

    fn elapsed_ms(&self) -> u64 {
        u64::try_from(self.started.elapsed().as_millis()).unwrap_or(u64::MAX)
    }
}

fn finished_text(relayed: Relayed) -> Result<String> {
    if relayed.failed {
        return Err(failed());
    }
    let text = relayed.text.trim();
    if text.is_empty() {
        return Err(GatewayError::Internal(anyhow::anyhow!(
            SUBAGENT_EMPTY_MESSAGE
        )));
    }
    Ok(text.to_string())
}

async fn relay_stream(
    mut stream: futures::stream::BoxStream<'static, std::result::Result<ChatEvent, ProviderError>>,
    delta_tx: &mpsc::UnboundedSender<String>,
    tally: &StreamTally,
) {
    while let Some(event) = stream.next().await {
        match event {
            Err(_) => {
                tally.update(|relayed| relayed.failed = true);
                break;
            }
            Ok(ChatEvent::Delta(chunk)) => {
                if !chunk.is_empty() {
                    let _ = delta_tx.send(chunk.clone());
                }
                tally.update(|relayed| relayed.text.push_str(&chunk));
            }
            Ok(event @ ChatEvent::Usage { .. }) => {
                tally.update(|relayed| relayed.usage.observe(&event));
            }
            Ok(ChatEvent::Done { .. }) => break,
            Ok(
                ChatEvent::ToolCall { .. }
                | ChatEvent::ToolCallDelta { .. }
                | ChatEvent::Reasoning { .. }
                | ChatEvent::RateLimit { .. },
            ) => {}
        }
    }
}

#[cfg(test)]
#[path = "subagent_model_tests.rs"]
mod tests;
