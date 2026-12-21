use super::*;

#[derive(Clone, Copy)]
pub(super) struct StreamOpen<'a> {
    pub(super) provider: &'a Arc<dyn ChatProvider>,
    pub(super) cred: &'a Credential,
    pub(super) chat_req: &'a ChatRequest,
    pub(super) request_id: Uuid,
    pub(super) provider_id: &'a str,
    pub(super) model_id: &'a str,
    pub(super) incoming_trace: Option<&'a crate::trace_context::TraceParent>,
    pub(super) retries_allowed: bool,
}

#[cfg(test)]
pub(super) async fn open_chat_stream_with_retry(
    open: StreamOpen<'_>,
) -> std::result::Result<
    BoxStream<'static, std::result::Result<ChatEvent, ProviderError>>,
    ProviderError,
> {
    let mut tracker = OpenTracker::default();
    open_chat_stream_tracked(open, &mut tracker).await
}

#[cfg(feature = "testing")]
pub(super) async fn open_reporting_billing(
    open: StreamOpen<'_>,
) -> (std::result::Result<(), ProviderError>, bool) {
    let mut tracker = OpenTracker::default();
    let opened = open_chat_stream_tracked(open, &mut tracker).await;
    (opened.map(|_| ()), tracker.may_have_billed)
}

#[derive(Debug, Default, Clone, Copy)]
pub(super) struct OpenTracker {
    pub may_have_billed: bool,
    pub in_flight: bool,
}

async fn open_chat_stream_tracked(
    open: StreamOpen<'_>,
    tracker: &mut OpenTracker,
) -> std::result::Result<
    BoxStream<'static, std::result::Result<ChatEvent, ProviderError>>,
    ProviderError,
> {
    let StreamOpen {
        request_id,
        provider_id,
        model_id,
        ..
    } = open;
    let attempts = open_with_retries(open, tracker);
    match tokio::time::timeout(
        crate::providers::stream_deadline::OPEN_ATTEMPTS_BUDGET,
        attempts,
    )
    .await
    {
        Ok(result) => result,
        Err(_) => {
            warn!(
                request_id = %request_id,
                provider = %provider_id,
                model = %model_id,
                "chat: provider did not answer within the open budget"
            );
            tracker.may_have_billed |= tracker.in_flight;
            Err(ProviderError::Timeout)
        }
    }
}

async fn open_with_retries(
    open: StreamOpen<'_>,
    tracker: &mut OpenTracker,
) -> std::result::Result<
    BoxStream<'static, std::result::Result<ChatEvent, ProviderError>>,
    ProviderError,
> {
    let StreamOpen {
        provider,
        cred,
        chat_req,
        request_id,
        provider_id,
        model_id,
        incoming_trace,
        retries_allowed,
    } = open;
    let traceparent = crate::trace_context::ChatTraceIds::for_request(request_id, incoming_trace)
        .provider_traceparent();
    let mut rate_limit_attempt = 0u32;
    let mut transient_attempt = 0u32;
    loop {
        tracker.in_flight = true;
        let opened =
            open_provider_stream(provider, cred, chat_req.clone(), traceparent.clone()).await;
        tracker.in_flight = false;
        let error = match opened {
            Ok(stream) => return Ok(stream),
            Err(error) => error,
        };
        tracker.may_have_billed |= crate::provisional_usage::provider_may_have_billed(&error);
        match error {
            ProviderError::RateLimited(retry_after)
                if retries_allowed && rate_limit_attempt < MAX_RATE_LIMIT_RETRIES =>
            {
                rate_limit_attempt += 1;
                let backoff = effective_rate_limit_backoff(rate_limit_attempt, retry_after);
                warn!(
                    request_id = %request_id,
                    provider = %provider_id,
                    model = %model_id,
                    attempt = rate_limit_attempt,
                    backoff_ms = backoff.as_millis() as u64,
                    used_server_retry_after = retry_after.is_some(),
                    "chat: provider rate-limited opening stream, retrying"
                );
                tokio::time::sleep(backoff).await;
            }
            e @ (ProviderError::Timeout
            | ProviderError::Unavailable
            | ProviderError::Interrupted)
                if retries_allowed && transient_attempt < transient_retry_allowance(&e) =>
            {
                transient_attempt += 1;
                let backoff = transient_retry_backoff(transient_attempt);
                warn!(
                    request_id = %request_id,
                    provider = %provider_id,
                    model = %model_id,
                    attempt = transient_attempt,
                    backoff_ms = backoff.as_millis() as u64,
                    error = %e,
                    "chat: transient network failure opening stream, retrying"
                );
                tokio::time::sleep(backoff).await;
            }
            e => {
                if let Some(reason) = e.not_configured_reason() {
                    warn!(
                        request_id = %request_id,
                        provider = %provider_id,
                        model = %model_id,
                        reason,
                        "chat: provider is not configured"
                    );
                }
                return Err(e);
            }
        }
    }
}

pub(super) struct MeteredOpen {
    pub provisional: crate::provisional_usage::ProvisionalUsage,
    pub upstream: BoxStream<'static, std::result::Result<ChatEvent, ProviderError>>,
}

pub(super) enum OpenFailure {
    Refused(GatewayError),
    Provider(ProviderError),
}

pub(super) struct MeterScope<'a> {
    pub admin: &'a Arc<dyn AdminClient>,
    pub authed: &'a AuthContext,
    pub selected: &'a ModelInfo,
    pub session_id: Uuid,
    pub request_id: Uuid,
    pub persona_name: Option<&'a str>,
    pub trace: Option<&'a crate::trace_context::TraceParent>,
}

pub(super) async fn open_metered(
    params: MeterScope<'_>,
    provider: &Arc<dyn ChatProvider>,
    cred: &Credential,
    chat_req: &ChatRequest,
    reservation: Option<crate::integration_budget::IntegrationBudgetReservation>,
) -> std::result::Result<MeteredOpen, OpenFailure> {
    let provisional = crate::provisional_meter::open(
        crate::provisional_meter::ProvisionalScope {
            admin: params.admin,
            authed: params.authed,
            selected: params.selected,
            session_id: Some(params.session_id),
            request_id: params.request_id,
            persona_name: params.persona_name,
            reservation,
        },
        crate::provisional_usage::ProvisionalUsage::estimated_prompt_tokens(chat_req),
    )
    .await
    .map_err(OpenFailure::Refused)?;
    let mut tracker = OpenTracker::default();
    match open_chat_stream_tracked(
        StreamOpen {
            provider,
            cred,
            chat_req,
            request_id: params.request_id,
            provider_id: &params.selected.provider_id,
            model_id: &params.selected.model_id,
            incoming_trace: params.trace,
            retries_allowed: reservation.is_none(),
        },
        &mut tracker,
    )
    .await
    {
        Ok(upstream) => Ok(MeteredOpen {
            provisional,
            upstream,
        }),
        Err(error) => {
            crate::provisional_usage::resolve_unopened(
                params.admin.as_ref(),
                params.authed,
                &provisional,
                tracker.may_have_billed,
            )
            .await;
            Err(OpenFailure::Provider(error))
        }
    }
}

#[cfg(test)]
#[path = "stream_open_tests.rs"]
mod tests;
