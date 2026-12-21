use super::*;

pub(super) struct ProvisionalHeartbeat {
    received: Arc<std::sync::atomic::AtomicU64>,
    _stop: tokio_util::sync::DropGuard,
}

impl ProvisionalHeartbeat {
    pub(super) fn start(
        lifecycle: &crate::lifecycle::Lifecycle,
        admin: &Arc<dyn AdminClient>,
        usage: &crate::provisional_usage::ProvisionalUsage,
    ) -> Self {
        let stop = tokio_util::sync::CancellationToken::new();
        let received = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let beat = BeatTarget {
            admin: Arc::clone(admin),
            tenant: usage.record.tenant_id,
            user: usage.record.user_id,
            key: usage.key.clone(),
            received: Arc::clone(&received),
        };
        lifecycle.spawn(beat.run(stop.clone()));
        Self {
            received,
            _stop: stop.drop_guard(),
        }
    }

    pub(super) fn record(&self, received_chars: usize) {
        self.received.store(
            u64::try_from(received_chars).unwrap_or(u64::MAX),
            std::sync::atomic::Ordering::Relaxed,
        );
    }
}

struct BeatTarget {
    admin: Arc<dyn AdminClient>,
    tenant: crate::ids::TenantId,
    user: crate::ids::UserId,
    key: String,
    received: Arc<std::sync::atomic::AtomicU64>,
}

impl BeatTarget {
    async fn run(self, stop: tokio_util::sync::CancellationToken) {
        let every = crate::provisional_usage::PROVISIONAL_HEARTBEAT_EVERY;
        let mut tick = tokio::time::interval_at(tokio::time::Instant::now() + every, every);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                biased;
                () = stop.cancelled() => break,
                _ = tick.tick() => {
                    let received = self.received.load(std::sync::atomic::Ordering::Relaxed);
                    if let Err(beat_error) = self
                        .admin
                        .checkpoint_provisional_usage(self.tenant, self.user, &self.key, received)
                        .await
                    {
                        warn!(error = %beat_error, "usage checkpoint unavailable; the last checkpoint is kept");
                    }
                }
            }
        }
    }
}

pub(super) enum UpstreamStep {
    Item(std::result::Result<ChatEvent, ProviderError>),
    Ended,
    CutOff,
    Checkpoint,
}

pub(super) struct UpstreamPump {
    cutoff: tokio_util::sync::CancellationToken,
    tick: tokio::time::Interval,
    request_id: Uuid,
}

impl UpstreamPump {
    pub(super) fn new(lifecycle: &crate::lifecycle::Lifecycle, request_id: Uuid) -> Self {
        let every = crate::provisional_meter::PROVISIONAL_CHECKPOINT_EVERY;
        let mut tick = tokio::time::interval_at(tokio::time::Instant::now() + every, every);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        Self {
            cutoff: lifecycle.stream_cutoff(),
            tick,
            request_id,
        }
    }

    pub(super) async fn next(
        &mut self,
        upstream: &mut BoxStream<'static, std::result::Result<ChatEvent, ProviderError>>,
    ) -> UpstreamStep {
        tokio::select! {
            biased;
            () = self.cutoff.cancelled() => {
                warn!(
                    request_id = %self.request_id,
                    "chat stream cut off by gateway shutdown; recording usage for the output received"
                );
                UpstreamStep::CutOff
            }
            _ = self.tick.tick() => UpstreamStep::Checkpoint,
            next = upstream.next() => next.map_or(UpstreamStep::Ended, UpstreamStep::Item),
        }
    }
}

pub(super) fn received_chars(text: &str, tool_calls: &[ToolCall], reasoning_chars: usize) -> usize {
    text.chars()
        .count()
        .saturating_add(super::super::usage_estimate::tool_call_chars(tool_calls))
        .saturating_add(reasoning_chars)
}

pub(super) struct UsageTally {
    pub prompt_tokens: u32,
    pub completion_tokens: u32,
    pub reasoning_tokens: u32,
    pub cache_read_tokens: u32,
    pub cache_write_tokens: u32,
    pub usage_reported: bool,
    pub assistant_persisted: bool,
}

pub(super) struct CommitScope<'a> {
    pub admin: &'a Arc<dyn AdminClient>,
    pub authed: &'a AuthContext,
    pub selected: &'a ModelInfo,
    pub provisional: &'a crate::provisional_usage::ProvisionalUsage,
    pub budget_reservation: Option<crate::integration_budget::IntegrationBudgetReservation>,
    pub session_id: Uuid,
    pub request_id: Uuid,
    pub start: Instant,
}

pub(super) async fn commit_usage(ctx: CommitScope<'_>, tally: &UsageTally) -> bool {
    let posts = tally.cache_write_tokens > 0
        || should_post_chat_usage(
            tally.assistant_persisted,
            tally.prompt_tokens,
            tally.completion_tokens,
        );
    let elapsed_ms = ctx.start.elapsed().as_millis();
    let record = posts.then(|| UsageRecord {
        tenant_id: ctx.authed.tenant(),
        user_id: ctx.authed.user(),
        model_id: ctx.selected.model_id.clone(),
        provider_id: ctx.selected.provider_id.clone(),
        input_tokens: tally.prompt_tokens,
        output_tokens: tally.completion_tokens,
        reasoning_tokens: tally.reasoning_tokens,
        cache_read_tokens: tally.cache_read_tokens,
        cache_write_tokens: tally.cache_write_tokens,
        agent_id: ctx.authed.integration_agent_id(),
        session_id: Some(ctx.session_id.to_string()),
        request_id: Some(ctx.request_id.to_string()),
        duration_ms: Some(u64::try_from(elapsed_ms).unwrap_or(u64::MAX)),
        client_id: ctx.authed.client_id().map(str::to_string),
        client_type: ctx.authed.client_type().map(str::to_string),
        usage_source: ctx.authed.usage_source().map(str::to_string),
        persona_name: ctx.provisional.record.persona_name.clone(),
        occurred_at: crate::clock::now()
            - chrono::Duration::milliseconds(i64::try_from(elapsed_ms).unwrap_or(i64::MAX)),
        measurement_source: if tally.usage_reported {
            crate::admin::UsageMeasurement::Reported
        } else {
            crate::admin::UsageMeasurement::Estimated
        },
        reservation_id: ctx.budget_reservation.map(|value| value.id),
        idempotency_key: Some(ctx.provisional.key.clone()),
    });
    match crate::provisional_usage::finish_provisional(
        ctx.admin.as_ref(),
        ctx.authed,
        ctx.provisional,
        record,
    )
    .await
    {
        Ok(()) => true,
        Err(commit_error) => {
            error!(error = %commit_error, "usage could not be committed; accounting failed");
            false
        }
    }
}
