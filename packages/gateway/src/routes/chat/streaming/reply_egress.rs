use std::collections::BTreeMap;

use super::*;
use gateway_core::content_dlp::DlpScanContext;
use gateway_core::reply_redactor::{RedactStep, StreamRedactor};

type Scanner = Arc<dyn crate::content_dlp::ContentScanner>;

pub(super) enum EgressStep {
    Emit(String),
    Withheld,
}

enum Source {
    Open,
    Detecting {
        scanner: Scanner,
        template: Box<dyn crate::content_dlp::ReplyDetector>,
    },
    WholeReply(Scanner),
    FailClosed,
}

enum Screen {
    Open,
    Streaming(StreamRedactor),
    WholeReply(Scanner, String),
    FailClosed,
}

struct Lane {
    screen: Screen,
    released: String,
}

impl Lane {
    fn feed(&mut self, text: &str) -> RedactStep {
        let step = match &mut self.screen {
            Screen::Open => RedactStep::Emit(text.to_string()),
            Screen::Streaming(redactor) => redactor.feed(text),
            Screen::WholeReply(_, held) => {
                held.push_str(text);
                RedactStep::Emit(String::new())
            }
            Screen::FailClosed if text.is_empty() => RedactStep::Emit(String::new()),
            Screen::FailClosed => RedactStep::Block,
        };
        self.note(step)
    }

    async fn finish(&mut self, authed: &AuthContext, scan_context: &DlpScanContext) -> RedactStep {
        let step = match &mut self.screen {
            Screen::Streaming(redactor) => redactor.finish(),
            Screen::WholeReply(scanner, held) => {
                let whole = std::mem::take(held);
                whole_reply_step(scanner.as_ref(), authed, scan_context, whole).await
            }
            Screen::Open | Screen::FailClosed => RedactStep::Emit(String::new()),
        };
        self.note(step)
    }

    fn note(&mut self, step: RedactStep) -> RedactStep {
        if let RedactStep::Emit(text) = &step {
            self.released.push_str(text);
        }
        step
    }

    fn into_report(self) -> Option<futures::future::BoxFuture<'static, ()>> {
        match self.screen {
            Screen::Streaming(redactor) => Some(redactor.report()),
            Screen::Open | Screen::WholeReply(..) | Screen::FailClosed => None,
        }
    }
}

pub(super) struct ReplyEgress {
    source: Source,
    authed: AuthContext,
    scan_context: DlpScanContext,
    masker: Box<dyn crate::content_dlp::StreamMasker>,
    text: Lane,
    reasoning: Option<Lane>,
    tools: BTreeMap<u32, Lane>,
    reports: Vec<futures::future::BoxFuture<'static, ()>>,
    withheld: bool,
    finished: bool,
}

pub(crate) fn reply_scan_context(request_id: Uuid, session_id: Uuid) -> DlpScanContext {
    DlpScanContext::surface(gateway_core::content_dlp::DLP_SURFACE_ASSISTANT_REPLY)
        .with_request(request_id)
        .with_session(session_id)
}

async fn open_source(
    scanner: Option<Scanner>,
    authed: &AuthContext,
    scan_context: &DlpScanContext,
) -> Source {
    let Some(scanner) = scanner else {
        return Source::Open;
    };
    match scanner.reply_detector(authed, scan_context).await {
        Ok(Some(template)) => Source::Detecting { scanner, template },
        Ok(None) => Source::WholeReply(scanner),
        Err(error) => {
            warn!(
                error = %error,
                "chat: streamed reply protection could not start; the reply is withheld"
            );
            Source::FailClosed
        }
    }
}

enum LanePlan {
    Ready(Screen),
    Detect(Scanner),
}

fn plan_lane(source: &Source) -> LanePlan {
    match source {
        Source::Open => LanePlan::Ready(Screen::Open),
        Source::WholeReply(scanner) => {
            LanePlan::Ready(Screen::WholeReply(Arc::clone(scanner), String::new()))
        }
        Source::FailClosed => LanePlan::Ready(Screen::FailClosed),
        Source::Detecting { scanner, template } => match template.fork() {
            Some(detector) => LanePlan::Ready(Screen::Streaming(StreamRedactor::new(detector))),
            None => LanePlan::Detect(Arc::clone(scanner)),
        },
    }
}

async fn detect_lane(
    scanner: Scanner,
    authed: &AuthContext,
    scan_context: &DlpScanContext,
) -> Screen {
    match scanner.reply_detector(authed, scan_context).await {
        Ok(Some(detector)) => Screen::Streaming(StreamRedactor::new(detector)),
        Ok(None) => Screen::WholeReply(scanner, String::new()),
        Err(_) => Screen::FailClosed,
    }
}

async fn lane_for(plan: LanePlan, authed: &AuthContext, scan_context: &DlpScanContext) -> Lane {
    let screen = match plan {
        LanePlan::Ready(screen) => screen,
        LanePlan::Detect(scanner) => detect_lane(scanner, authed, scan_context).await,
    };
    Lane {
        screen,
        released: String::new(),
    }
}

impl ReplyEgress {
    pub(super) async fn open(
        scanner: Option<Scanner>,
        authed: &AuthContext,
        scan_context: DlpScanContext,
        reply_masker: Option<&Arc<dyn crate::content_dlp::ReplyMasker>>,
    ) -> Self {
        let source = open_source(scanner, authed, &scan_context).await;
        let text = lane_for(plan_lane(&source), authed, &scan_context).await;
        Self {
            source,
            authed: authed.clone(),
            scan_context,
            masker: crate::content_dlp::reply_stream(reply_masker),
            text,
            reasoning: None,
            tools: BTreeMap::new(),
            reports: Vec::new(),
            withheld: false,
            finished: false,
        }
    }

    pub(super) fn feed(&mut self, delta: &str) -> EgressStep {
        if self.withheld {
            return EgressStep::Withheld;
        }
        let masked = self.masker.feed(delta);
        let step = self.text.feed(&masked);
        self.settle(step)
    }

    pub(super) async fn feed_reasoning(&mut self, delta: &str) -> EgressStep {
        if self.withheld {
            return EgressStep::Withheld;
        }
        if self.reasoning.is_none() {
            self.reasoning =
                Some(lane_for(plan_lane(&self.source), &self.authed, &self.scan_context).await);
        }
        let Some(lane) = self.reasoning.as_mut() else {
            return EgressStep::Withheld;
        };
        let step = lane.feed(delta);
        self.settle(step)
    }

    pub(super) async fn finish_reasoning(&mut self) -> EgressStep {
        let Some(mut lane) = self.reasoning.take() else {
            return EgressStep::Emit(String::new());
        };
        if self.withheld {
            return EgressStep::Withheld;
        }
        let step = lane.finish(&self.authed, &self.scan_context).await;
        self.reports.extend(lane.into_report());
        self.settle(step)
    }

    pub(super) async fn feed_tool_arguments(&mut self, index: u32, delta: &str) -> EgressStep {
        if self.withheld {
            return EgressStep::Withheld;
        }
        if !self.tools.contains_key(&index) {
            let lane = lane_for(plan_lane(&self.source), &self.authed, &self.scan_context).await;
            self.tools.insert(index, lane);
        }
        let Some(lane) = self.tools.get_mut(&index) else {
            return EgressStep::Withheld;
        };
        let step = lane.feed(delta);
        self.settle(step)
    }

    pub(super) fn streamed_tool_arguments(&self, index: u32) -> bool {
        self.tools.contains_key(&index)
    }

    pub(super) async fn finish_tool_arguments(&mut self, index: u32) -> Option<(String, String)> {
        let mut lane = self.tools.remove(&index)?;
        if self.withheld {
            return None;
        }
        let step = lane.finish(&self.authed, &self.scan_context).await;
        let released = lane.released.clone();
        self.reports.extend(lane.into_report());
        match self.settle(step) {
            EgressStep::Emit(tail) => Some((tail, released)),
            EgressStep::Withheld => None,
        }
    }

    pub(super) async fn screen_whole(&mut self, text: &str) -> Option<String> {
        if self.withheld {
            return None;
        }
        let mut lane = lane_for(plan_lane(&self.source), &self.authed, &self.scan_context).await;
        let first = lane.feed(text);
        if let EgressStep::Withheld = self.settle(first) {
            return None;
        }
        let last = lane.finish(&self.authed, &self.scan_context).await;
        let released = lane.released.clone();
        self.reports.extend(lane.into_report());
        match self.settle(last) {
            EgressStep::Emit(_) => Some(released),
            EgressStep::Withheld => None,
        }
    }

    pub(super) async fn finish(&mut self) -> EgressStep {
        if self.withheld {
            return EgressStep::Withheld;
        }
        if self.finished {
            return EgressStep::Emit(String::new());
        }
        self.finished = true;
        let tail = self.masker.finish();
        let first = self.text.feed(&tail);
        let EgressStep::Emit(mut released) = self.settle(first) else {
            return EgressStep::Withheld;
        };
        let last = self.text.finish(&self.authed, &self.scan_context).await;
        match self.settle(last) {
            EgressStep::Emit(text) => {
                released.push_str(&text);
                EgressStep::Emit(released)
            }
            EgressStep::Withheld => EgressStep::Withheld,
        }
    }

    pub(super) fn is_withheld(&self) -> bool {
        self.withheld
    }

    pub(super) fn persisted_text(&self) -> String {
        if self.withheld {
            return crate::content_dlp::POLICY_WITHHELD_REPLY.to_string();
        }
        self.text.released.clone()
    }

    pub(super) fn into_reports(self) -> Vec<futures::future::BoxFuture<'static, ()>> {
        let mut reports = self.reports;
        reports.extend(self.text.into_report());
        reports.extend(self.reasoning.and_then(Lane::into_report));
        reports.extend(self.tools.into_values().filter_map(Lane::into_report));
        reports
    }

    fn settle(&mut self, step: RedactStep) -> EgressStep {
        match step {
            RedactStep::Emit(text) => EgressStep::Emit(text),
            RedactStep::Block => {
                self.withheld = true;
                EgressStep::Withheld
            }
        }
    }
}

async fn whole_reply_step(
    scanner: &dyn crate::content_dlp::ContentScanner,
    authed: &AuthContext,
    scan_context: &DlpScanContext,
    whole: String,
) -> RedactStep {
    if whole.is_empty() {
        return RedactStep::Emit(whole);
    }
    match scanner.process(authed, scan_context, &whole).await {
        Ok(outcome) => RedactStep::Emit(outcome.text),
        Err(error) => {
            warn!(error = %error, "chat: assistant reply refused by content policy");
            RedactStep::Block
        }
    }
}

pub(super) fn arguments_stay_valid(original: &str, redacted: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(original).is_err()
        || serde_json::from_str::<serde_json::Value>(redacted).is_ok()
}
