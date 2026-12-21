use super::*;
pub(crate) use ellmgate_gateway_api::turn_events::{
    ContextCompacted, ProviderRetried, ProviderRetryStage, QuotaLimit, QuotaLimitKind,
    RateLimitSnapshot, ReasoningDelta, SubagentDelta, SubagentDone, SubagentFailed,
    SubagentStarted, TextDelta, ToolCallRequested, ToolEnded, ToolRunStatus, ToolStarted,
    TurnEvent, TurnFailed, TurnFailureCode, TurnFinishReason, TurnFinished, TurnUsage,
};
use gateway_core::request_options::{ToolChoice, ToolChoiceMode};
use std::collections::HashMap;

#[path = "stream_open.rs"]
mod stream_open;
use stream_open::{MeterScope, MeteredOpen, OpenFailure};

#[cfg(feature = "testing")]
pub(crate) async fn open_provider_stream_for_testing(
    target: crate::routes::chat::testing::ProviderOpen<'_>,
) -> (std::result::Result<(), ProviderError>, bool) {
    stream_open::open_reporting_billing(stream_open::StreamOpen {
        provider: target.provider,
        cred: target.cred,
        chat_req: target.chat_req,
        request_id: target.request_id,
        provider_id: target.provider_id,
        model_id: target.model_id,
        incoming_trace: None,
        retries_allowed: true,
    })
    .await
}

#[path = "stream_accounting.rs"]
mod stream_accounting;

const SSE_CHANNEL_CAPACITY: usize = 256;
pub(crate) const ACCOUNTING_FAILURE_MESSAGE: &str = "usage accounting unavailable";
pub(crate) const ACCOUNTING_FAILURE_CODE: &str = "accounting_unavailable";

const MAX_RATE_LIMIT_RETRIES: u32 = 2;

const LARGE_PAYLOAD_RETRY_SKIP_MESSAGE_COUNT: usize = 40;

const MAX_TRANSIENT_RETRIES: u32 = 2;

const TRANSIENT_RETRY_DELAYS_MS: [u64; 2] = [500, 1500];

const MAX_TIMEOUT_RETRIES: u32 = 1;

fn transient_retry_allowance(err: &ProviderError) -> u32 {
    match err {
        ProviderError::Timeout => MAX_TIMEOUT_RETRIES,
        _ => MAX_TRANSIENT_RETRIES,
    }
}

async fn open_provider_stream(
    provider: &Arc<dyn ChatProvider>,
    cred: &Credential,
    chat_req: ChatRequest,
    traceparent: String,
) -> std::result::Result<
    BoxStream<'static, std::result::Result<ChatEvent, ProviderError>>,
    ProviderError,
> {
    if chat_req
        .messages
        .iter()
        .any(|message| message.reasoning.is_some())
        && !provider.supports_reasoning_history()
    {
        return Err(ProviderError::BadRequest(
            "reasoning history is unsupported for this provider protocol".into(),
        ));
    }
    crate::providers::stream_deadline::open_guarded(
        crate::providers::stream_deadline::StreamDeadlines::configured(),
        crate::trace_context::scope_outbound(traceparent, provider.chat_stream(cred, chat_req)),
    )
    .await
}

fn transient_retry_backoff(attempt: u32) -> std::time::Duration {
    let index = (attempt.saturating_sub(1) as usize).min(TRANSIENT_RETRY_DELAYS_MS.len() - 1);
    std::time::Duration::from_millis(TRANSIENT_RETRY_DELAYS_MS[index])
}

fn rate_limit_retry_base_backoff(attempt: u32) -> std::time::Duration {
    let millis = 8000u64.saturating_mul(1u64 << attempt.saturating_sub(1));
    std::time::Duration::from_millis(millis.min(20_000))
}

const RATE_LIMIT_JITTER_FRACTION: f64 = 0.25;

fn apply_jitter(base: std::time::Duration, random_unit: f64) -> std::time::Duration {
    let factor = 1.0 + RATE_LIMIT_JITTER_FRACTION * random_unit.clamp(0.0, 1.0);
    std::time::Duration::from_secs_f64(base.as_secs_f64() * factor)
}

fn rate_limit_retry_backoff(attempt: u32) -> std::time::Duration {
    apply_jitter(
        rate_limit_retry_base_backoff(attempt),
        rand::random::<f64>(),
    )
}

const MAX_RATE_LIMIT_BACKOFF: std::time::Duration = std::time::Duration::from_secs(30);

fn effective_rate_limit_backoff(
    attempt: u32,
    retry_after: Option<std::time::Duration>,
) -> std::time::Duration {
    retry_after
        .unwrap_or_else(|| rate_limit_retry_backoff(attempt))
        .min(MAX_RATE_LIMIT_BACKOFF)
}

pub(crate) const COMPACTION_HEADER: &str = "x-ellmgate-context-compacted";

pub(crate) fn with_compaction_notice(
    mut response: axum::response::Response,
    compacted: bool,
) -> axum::response::Response {
    if compacted {
        response.headers_mut().insert(
            COMPACTION_HEADER,
            axum::http::HeaderValue::from_static("true"),
        );
    }
    response
}

pub(crate) fn compaction_turn_event() -> TurnEvent {
    TurnEvent::Compaction(ContextCompacted {
        message: crate::session_compaction::COMPACTED_NOTICE.to_string(),
    })
}

async fn emit_compaction_notice(
    sse_tx: &mpsc::Sender<std::result::Result<Event, Infallible>>,
    wire_mode: WireMode,
    compacted: bool,
) {
    if compacted && wire_mode == WireMode::Native {
        emit_native_sse(sse_tx, compaction_turn_event()).await;
    }
}

pub(crate) fn turn_sse_response(
    stream: BoxStream<'static, std::result::Result<Event, Infallible>>,
    wire_mode: WireMode,
) -> axum::response::Response {
    if wire_mode != WireMode::Native {
        let unnumbered = stream.filter_map(|frame| {
            std::future::ready(match frame {
                Ok(event) => event.unnumbered(),
                Err(never) => match never {},
            })
        });
        return crate::routes::sse_frame::event_stream_response(unnumbered);
    }
    let ids = ellmgate_sse::EventIds::default();
    let encoded = stream.filter_map(move |frame| {
        std::future::ready(match frame {
            Ok(event) => event.encode(&ids),
            Err(never) => match never {},
        })
    });
    let opening =
        futures::stream::once(async { ellmgate_sse::encode_retry(ellmgate_sse::RETRY_MS) });
    crate::routes::sse_frame::event_stream_response(opening.chain(encoded))
}

pub(crate) fn turn_sse(event: &TurnEvent) -> Option<Event> {
    match event.data_json() {
        Ok(data) => Some(Event::house(event.name(), data)),
        Err(error) => {
            error!(error = %error, event = event.name(), "turn event serialize");
            None
        }
    }
}

async fn emit_native_sse(
    sse_tx: &mpsc::Sender<std::result::Result<Event, Infallible>>,
    event: TurnEvent,
) {
    if let Some(ev) = turn_sse(&event) {
        let _ = sse_tx.send(Ok(ev)).await;
    }
}

mod agentic;
pub(crate) use agentic::*;

mod start;
pub(crate) use start::*;

struct StreamCtx {
    reply_persona_name: Option<String>,
    screened_reasoning: Option<gateway_core::providers::ReasoningHistory>,
    lifecycle: crate::lifecycle::Lifecycle,
    provisional: crate::provisional_usage::ProvisionalUsage,
    budget_reservation: Option<crate::integration_budget::IntegrationBudgetReservation>,
    upstream: BoxStream<'static, std::result::Result<ChatEvent, ProviderError>>,
    client_tool_policy: Option<ClientToolPolicy>,
    sse_tx: Option<mpsc::Sender<std::result::Result<Event, Infallible>>>,
    _stream_permit: Option<tokio::sync::OwnedSemaphorePermit>,
    buffered_tx: Option<oneshot::Sender<BufferedChatOutcome>>,
    emit_terminal_sse: bool,
    db: Db,
    kek: Arc<RootKek>,
    admin: Arc<dyn AdminClient>,
    advisor: Arc<dyn AdvisorEvaluator>,
    advisor_entitled: bool,
    observability_entitled: bool,
    chat_audit_enabled: bool,
    reply_masker: Option<Arc<dyn crate::content_dlp::ReplyMasker>>,
    content_scanner: Option<Arc<dyn crate::content_dlp::ContentScanner>>,
    authed: AuthContext,
    session_id: Uuid,
    selected: ModelInfo,
    user_message_id: Option<Uuid>,
    request_id: Uuid,
    caller: CallerMeta,
    attachment_count: u32,
    attachment_bytes: u64,
    providers: Arc<ProviderRegistry>,
    user_content: Option<String>,
    is_first_user_turn: bool,
    title_model: Option<ModelInfo>,
    start: Instant,
    wire_mode: WireMode,
    request_log_surface: request_log::RequestLogSurface,
    wire_model: String,
    chunk_meta: compat::OpenAiChunkMeta,
    responses_sse: Option<ResponsesStreamState>,
    tool_call_count: u32,
    openai_role_sent: bool,
    openai_tool_deltas_sent: bool,
    content_sse_emitted: bool,
    wire_user_hash: Option<String>,
    wiki: Option<&'static dyn crate::wiki_seam::WikiExtension>,
    wiki_injected: Vec<crate::wiki_seam::WikiInjectMeta>,
    wiki_retrieval_query: Option<String>,
    wiki_retrieval_audit_id: Option<String>,
    evidence_files: Vec<crate::wiki_seam::EvidenceFileRef>,
    history: Vec<ChatMessage>,
    retry_cred: Credential,
    retry_chat_req: ChatRequest,
    rate_limit_retries_remaining: u32,
    transient_retries_remaining: u32,
    prose_cleanup: Option<Arc<crate::language_policy::CleanupRules>>,
}

struct ClientToolPolicy {
    names: Vec<String>,
    requires_call: bool,
}

impl ClientToolPolicy {
    fn for_request(params: &StartStreamParams) -> Option<Self> {
        (params.authed.is_integration() && params.agent_tool_registry.is_none()).then(|| {
            Self::new(
                params.tools.as_deref().unwrap_or_default(),
                params.tool_choice.as_ref(),
            )
        })
    }

    fn new(tools: &[ToolDefinition], choice: Option<&ToolChoice>) -> Self {
        let names = tools
            .iter()
            .filter(|tool| tool.r#type == "function" && !tool.function.name.is_empty())
            .filter(|tool| match choice {
                Some(ToolChoice::Mode(ToolChoiceMode::None)) => false,
                Some(ToolChoice::Function(named)) => tool.function.name == named.function.name,
                _ => true,
            })
            .map(|tool| tool.function.name.clone())
            .collect();
        let requires_call = matches!(
            choice,
            Some(ToolChoice::Mode(ToolChoiceMode::Required) | ToolChoice::Function(_))
        );
        Self {
            names,
            requires_call,
        }
    }

    fn permits(&self, name: &str) -> bool {
        self.names.iter().any(|allowed| allowed == name)
    }
}

struct ResponsesFunctionItem {
    item_id: String,
    call_id: String,
    output_index: u32,
    name: String,
    arguments: String,
    announced: bool,
}

struct ResponsesMessageItem {
    item_id: String,
    output_index: u32,
}

struct ResponsesStreamState {
    meta: compat::ResponsesSseMeta,
    message: Option<ResponsesMessageItem>,
    emitted_text: String,
    functions: HashMap<String, ResponsesFunctionItem>,
    next_output_index: u32,
}

mod emit;
pub(crate) use emit::*;

mod responses_state;

mod client_batch;
mod persist;
use persist::*;

mod reply_egress;
use reply_egress::*;

mod reply_frames;
use reply_frames::*;

mod subagent_egress;
use subagent_egress::*;

#[cfg(test)]
pub(super) const STREAMING_SOURCE: &str = concat!(
    include_str!("streaming.rs"),
    include_str!("streaming/agentic.rs"),
    include_str!("streaming/start.rs"),
    include_str!("streaming/emit.rs"),
    include_str!("streaming/persist.rs"),
);

#[cfg(test)]
#[path = "context_governance_stream_tests.rs"]
mod context_governance_stream_tests;

#[cfg(test)]
#[path = "quota_stream_tests.rs"]
mod quota_stream_tests;

#[cfg(test)]
#[path = "streaming_error_message_tests.rs"]
mod stream_error_message_tests;

#[cfg(test)]
#[path = "streaming_rate_limit_retry_tests.rs"]
mod rate_limit_retry_tests;

#[cfg(test)]
#[path = "usage_idempotency_stream_tests.rs"]
mod usage_idempotency_stream_tests;

#[cfg(test)]
#[path = "usage_persona_stream_tests.rs"]
mod usage_persona_stream_tests;

#[cfg(test)]
#[path = "model_options_stream_tests.rs"]
mod model_options_stream_tests;

#[cfg(test)]
#[path = "advisor_stream_tests.rs"]
mod advisor_stream_tests;

#[cfg(test)]
#[path = "shutdown_cutoff_stream_tests.rs"]
mod shutdown_cutoff_stream_tests;

#[cfg(test)]
#[path = "provisional_usage_stream_tests.rs"]
mod provisional_usage_stream_tests;

#[cfg(test)]
#[path = "stream_heartbeat_tests.rs"]
mod stream_heartbeat_tests;

#[cfg(test)]
#[path = "finish_reason_tests.rs"]
mod finish_reason_tests;

#[cfg(test)]
#[path = "organisation_policy_stream_tests.rs"]
mod organisation_policy_stream_tests;

#[cfg(test)]
#[path = "turn_sse_response_tests.rs"]
mod turn_sse_response_tests;

#[cfg(test)]
#[path = "streamed_reply_dlp_tests.rs"]
mod streamed_reply_dlp_tests;

#[cfg(test)]
#[path = "stream_refusal_codes_tests.rs"]
mod stream_refusal_codes_tests;

#[cfg(test)]
mod reasoning_transport_guard_tests {
    use super::*;
    struct Unsupported;
    #[async_trait::async_trait]
    impl ChatProvider for Unsupported {
        async fn chat_stream(
            &self,
            _: &Credential,
            _: ChatRequest,
        ) -> std::result::Result<
            BoxStream<'static, std::result::Result<ChatEvent, ProviderError>>,
            ProviderError,
        > {
            panic!("unsupported reasoning must be refused before transport")
        }
    }
    #[tokio::test]
    async fn unsupported_reasoning_history_is_refused_before_dispatch() {
        let provider: Arc<dyn ChatProvider> = Arc::new(Unsupported);
        let mut message = ChatMessage::text(MessageRole::Assistant, "answer".into());
        message.reasoning = Some(
            crate::providers::ReasoningHistory::try_from("fixture reasoning".to_owned()).unwrap(),
        );
        let request = ChatRequest {
            messages: vec![message],
            ..Default::default()
        };
        let credential = Credential::new(secrecy::SecretString::from("fixture-only".to_owned()));
        let result = open_provider_stream(&provider, &credential, request, String::new()).await;
        assert!(matches!(result, Err(ProviderError::BadRequest(_))));
    }
}
