use ellmgate_client::{
    CreateSessionExportRequest, DepartmentAudience, ExportPurpose, SessionExportAudience,
    SessionExportAudienceCandidates, SessionExportAudienceFlags, SessionExportAudienceUser,
    SessionExportError, SessionExportPolicy, SessionExportPreview, SessionExportReceipt,
    audience_user_label, view_audience,
};
use ratatui::crossterm::event::KeyCode;

pub use crate::session_export_list::{ExportsCommand, ExportsConfirm, ExportsPanel, short_date};

const TTL_INPUT_MAX_CHARS: usize = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShareStep {
    Purpose,
    Audience,
    Expiry,
    Preview,
    Done,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AudienceKind {
    User,
    Role,
    Department,
}

impl AudienceKind {
    pub fn label(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Role => "role",
            Self::Department => "department",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AudienceCandidate {
    pub kind: AudienceKind,
    pub id: String,
    pub label: String,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShareCommand {
    None,
    Close,
    Search(String),
    Preview,
    Submit(CreateSessionExportRequest),
    Copy(String),
}

pub struct ShareDialog {
    pub session_id: String,
    pub session_title: String,
    pub step: ShareStep,
    pub purposes: Vec<ExportPurpose>,
    pub purpose_index: usize,
    pub rules: SessionExportAudienceFlags,
    pub query: String,
    pub candidates: Vec<AudienceCandidate>,
    pub cursor: usize,
    pub selected: Vec<AudienceCandidate>,
    pub include_sub_departments: bool,
    pub ttl_input: String,
    pub max_ttl_days: u32,
    pub preview: Option<SessionExportPreview>,
    pub loading: bool,
    pub submitting: bool,
    pub receipt: Option<SessionExportReceipt>,
    pub error: Option<String>,
}

fn user_candidate(user: &SessionExportAudienceUser) -> AudienceCandidate {
    AudienceCandidate {
        kind: AudienceKind::User,
        id: user.id.clone(),
        label: audience_user_label(user),
        detail: user.email.clone(),
    }
}

pub fn candidates_from_search(search: &SessionExportAudienceCandidates) -> Vec<AudienceCandidate> {
    let rules = search.audience;
    let users = search
        .users
        .iter()
        .filter(|_| rules.users)
        .map(user_candidate);
    let roles = search
        .roles
        .iter()
        .filter(|_| rules.roles)
        .map(|role| AudienceCandidate {
            kind: AudienceKind::Role,
            id: role.id.clone(),
            label: role.name.clone(),
            detail: String::new(),
        });
    let departments = search
        .departments
        .iter()
        .filter(|_| rules.departments)
        .map(|department| AudienceCandidate {
            kind: AudienceKind::Department,
            id: department.id.clone(),
            label: department.name.clone(),
            detail: department.code.clone(),
        });
    users.chain(roles).chain(departments).collect()
}

impl ShareDialog {
    pub fn new(session_id: String, session_title: String, policy: &SessionExportPolicy) -> Self {
        let purposes = if policy.allowed_purposes.is_empty() {
            vec![ExportPurpose::Colleague]
        } else {
            policy.allowed_purposes.clone()
        };
        let max_ttl_days = u32::try_from(policy.max_ttl_days)
            .unwrap_or(u32::MAX)
            .max(1);
        let default_ttl = u32::try_from(policy.default_ttl_days)
            .unwrap_or(u32::MAX)
            .clamp(1, max_ttl_days);
        Self {
            session_id,
            session_title,
            step: ShareStep::Purpose,
            purposes,
            purpose_index: 0,
            rules: policy.audience,
            query: String::new(),
            candidates: Vec::new(),
            cursor: 0,
            selected: Vec::new(),
            include_sub_departments: false,
            ttl_input: default_ttl.to_string(),
            max_ttl_days,
            preview: None,
            loading: false,
            submitting: false,
            receipt: None,
            error: None,
        }
    }

    pub fn purpose(&self) -> ExportPurpose {
        self.purposes
            .get(self.purpose_index)
            .copied()
            .unwrap_or(ExportPurpose::Colleague)
    }

    pub fn needs_audience(&self) -> bool {
        self.purpose() != ExportPurpose::Support
    }

    pub fn ttl_days(&self) -> Option<u32> {
        self.ttl_input
            .parse::<u32>()
            .ok()
            .filter(|days| (1..=self.max_ttl_days).contains(days))
    }

    pub fn can_include_sub_departments(&self) -> bool {
        self.rules.departments
            && self.rules.include_sub_departments
            && self
                .selected
                .iter()
                .any(|entry| entry.kind == AudienceKind::Department)
    }

    pub fn is_selected(&self, candidate: &AudienceCandidate) -> bool {
        self.selected
            .iter()
            .any(|chosen| chosen.kind == candidate.kind && chosen.id == candidate.id)
    }

    pub fn handle_key(&mut self, code: KeyCode) -> ShareCommand {
        match self.step {
            ShareStep::Purpose => self.purpose_key(code),
            ShareStep::Audience => self.audience_key(code),
            ShareStep::Expiry => self.expiry_key(code),
            ShareStep::Preview => self.preview_key(code),
            ShareStep::Done => self.done_key(code),
        }
    }

    fn purpose_key(&mut self, code: KeyCode) -> ShareCommand {
        match code {
            KeyCode::Esc => ShareCommand::Close,
            KeyCode::Up => {
                self.purpose_index = self.purpose_index.saturating_sub(1);
                ShareCommand::None
            }
            KeyCode::Down => {
                self.purpose_index = (self.purpose_index + 1).min(self.purposes.len() - 1);
                ShareCommand::None
            }
            KeyCode::Enter => {
                self.error = None;
                if self.needs_audience() {
                    self.step = ShareStep::Audience;
                    ShareCommand::Search(self.query.clone())
                } else {
                    self.selected.clear();
                    self.step = ShareStep::Expiry;
                    ShareCommand::None
                }
            }
            _ => ShareCommand::None,
        }
    }

    fn audience_key(&mut self, code: KeyCode) -> ShareCommand {
        match code {
            KeyCode::Esc => {
                self.error = None;
                self.step = ShareStep::Purpose;
                ShareCommand::None
            }
            KeyCode::Up => {
                self.cursor = self.cursor.saturating_sub(1);
                ShareCommand::None
            }
            KeyCode::Down => {
                if !self.candidates.is_empty() {
                    self.cursor = (self.cursor + 1).min(self.candidates.len() - 1);
                }
                ShareCommand::None
            }
            KeyCode::Tab if self.can_include_sub_departments() => {
                self.include_sub_departments = !self.include_sub_departments;
                ShareCommand::None
            }
            KeyCode::Char(' ') => {
                self.toggle_cursor();
                ShareCommand::None
            }
            KeyCode::Backspace => {
                if self.query.pop().is_some() {
                    ShareCommand::Search(self.query.clone())
                } else {
                    ShareCommand::None
                }
            }
            KeyCode::Char(ch) => {
                if self.query.chars().count() < ellmgate_client::AUDIENCE_QUERY_MAX_CHARS {
                    self.query.push(ch);
                }
                ShareCommand::Search(self.query.clone())
            }
            KeyCode::Enter => {
                if self.purpose() == ExportPurpose::Colleague && self.selected.is_empty() {
                    self.error = Some(String::from(
                        "Select at least one person, role or department (space to select)",
                    ));
                    return ShareCommand::None;
                }
                self.error = None;
                self.step = ShareStep::Expiry;
                ShareCommand::None
            }
            _ => ShareCommand::None,
        }
    }

    fn toggle_cursor(&mut self) {
        let Some(candidate) = self.candidates.get(self.cursor).cloned() else {
            return;
        };
        if candidate.kind == AudienceKind::Department {
            self.include_sub_departments = false;
        }
        if self.is_selected(&candidate) {
            self.selected
                .retain(|chosen| !(chosen.kind == candidate.kind && chosen.id == candidate.id));
        } else {
            self.selected.push(candidate);
        }
        self.error = None;
    }

    fn expiry_key(&mut self, code: KeyCode) -> ShareCommand {
        match code {
            KeyCode::Esc => {
                self.error = None;
                self.step = if self.needs_audience() {
                    ShareStep::Audience
                } else {
                    ShareStep::Purpose
                };
                ShareCommand::None
            }
            KeyCode::Up => {
                let current = self.ttl_input.parse::<u32>().unwrap_or(0);
                self.ttl_input = current
                    .saturating_add(1)
                    .clamp(1, self.max_ttl_days)
                    .to_string();
                ShareCommand::None
            }
            KeyCode::Down => {
                let current = self.ttl_input.parse::<u32>().unwrap_or(2);
                self.ttl_input = current
                    .saturating_sub(1)
                    .clamp(1, self.max_ttl_days)
                    .to_string();
                ShareCommand::None
            }
            KeyCode::Backspace => {
                self.ttl_input.pop();
                ShareCommand::None
            }
            KeyCode::Char(ch) if ch.is_ascii_digit() => {
                if self.ttl_input.len() < TTL_INPUT_MAX_CHARS {
                    self.ttl_input.push(ch);
                }
                ShareCommand::None
            }
            KeyCode::Enter => {
                if self.ttl_days().is_none() {
                    self.error = Some(format!(
                        "Expiry must be between 1 and {} days",
                        self.max_ttl_days
                    ));
                    return ShareCommand::None;
                }
                self.error = None;
                self.step = ShareStep::Preview;
                self.request_preview()
            }
            _ => ShareCommand::None,
        }
    }

    fn request_preview(&mut self) -> ShareCommand {
        self.preview = None;
        self.loading = true;
        self.error = None;
        ShareCommand::Preview
    }

    fn preview_key(&mut self, code: KeyCode) -> ShareCommand {
        if self.submitting {
            return ShareCommand::None;
        }
        match code {
            KeyCode::Esc | KeyCode::Char('n') | KeyCode::Char('N') => {
                self.preview = None;
                self.loading = false;
                self.error = None;
                self.step = ShareStep::Expiry;
                ShareCommand::None
            }
            KeyCode::Enter | KeyCode::Char('y') | KeyCode::Char('Y') => {
                if self.loading {
                    return ShareCommand::None;
                }
                match self.build_request() {
                    Some(request) => {
                        self.submitting = true;
                        self.error = None;
                        ShareCommand::Submit(request)
                    }
                    None => self.request_preview(),
                }
            }
            _ => ShareCommand::None,
        }
    }

    fn done_key(&mut self, code: KeyCode) -> ShareCommand {
        match code {
            KeyCode::Char('c') | KeyCode::Char('C') => self
                .receipt
                .as_ref()
                .map(|receipt| ShareCommand::Copy(receipt.id.clone()))
                .unwrap_or(ShareCommand::None),
            KeyCode::Esc | KeyCode::Enter | KeyCode::Char('q') => ShareCommand::Close,
            _ => ShareCommand::None,
        }
    }

    pub fn build_audience(&self) -> SessionExportAudience {
        if !self.needs_audience() {
            return view_audience(Vec::new(), Vec::new(), Vec::new());
        }
        let ids = |kind: AudienceKind| -> Vec<String> {
            self.selected
                .iter()
                .filter(|chosen| chosen.kind == kind)
                .map(|chosen| chosen.id.clone())
                .collect()
        };
        view_audience(
            ids(AudienceKind::User),
            ids(AudienceKind::Role),
            ids(AudienceKind::Department)
                .into_iter()
                .map(|id| DepartmentAudience {
                    id,
                    include_sub_departments: self.rules.include_sub_departments
                        && self.include_sub_departments,
                })
                .collect(),
        )
    }

    pub fn build_request(&self) -> Option<CreateSessionExportRequest> {
        let preview = self.preview.as_ref()?;
        Some(CreateSessionExportRequest {
            preview_id: preview.preview_id.clone(),
            purpose: Some(self.purpose()),
            ttl_days: self.ttl_days(),
            audience: Some(self.build_audience()),
        })
    }

    pub fn apply_search(
        &mut self,
        query: &str,
        result: Result<SessionExportAudienceCandidates, SessionExportError>,
    ) {
        if self.step != ShareStep::Audience || query != self.query {
            return;
        }
        match result {
            Ok(search) => {
                self.rules = search.audience;
                if !self.can_include_sub_departments() {
                    self.include_sub_departments = false;
                }
                self.candidates = candidates_from_search(&search);
                self.cursor = self.cursor.min(self.candidates.len().saturating_sub(1));
            }
            Err(error) => {
                self.candidates.clear();
                self.cursor = 0;
                self.error = Some(error.user_message());
            }
        }
    }

    pub fn apply_preview(&mut self, result: Result<SessionExportPreview, SessionExportError>) {
        if self.step != ShareStep::Preview || !self.loading {
            return;
        }
        self.loading = false;
        match result {
            Ok(preview) => {
                self.preview = Some(preview);
                self.error = None;
            }
            Err(error) => self.error = Some(error.user_message()),
        }
    }

    pub fn apply_receipt(&mut self, result: Result<SessionExportReceipt, SessionExportError>) {
        if !self.submitting {
            return;
        }
        self.submitting = false;
        match result {
            Ok(receipt) => {
                self.receipt = Some(receipt);
                self.error = None;
                self.step = ShareStep::Done;
            }
            Err(error) => {
                if error.code == "preview_expired" {
                    self.preview = None;
                }
                self.error = Some(error.user_message());
            }
        }
    }
}

pub fn human_bytes(bytes: u64) -> String {
    const UNITS: [&str; 4] = ["B", "KB", "MB", "GB"];
    let mut value = bytes as f64;
    let mut unit = 0;
    while value >= 1024.0 && unit + 1 < UNITS.len() {
        value /= 1024.0;
        unit += 1;
    }
    if unit == 0 {
        format!("{bytes} B")
    } else {
        format!("{value:.1} {}", UNITS[unit])
    }
}

fn human_duration(ms: u64) -> String {
    let minutes = ms / 60_000;
    if minutes >= 60 {
        format!("{}h {}m", minutes / 60, minutes % 60)
    } else if minutes > 0 {
        format!("{minutes}m")
    } else {
        format!("{}s", ms / 1000)
    }
}

pub fn preview_lines(preview: &SessionExportPreview) -> Vec<String> {
    let stats = &preview.stats;
    let mut lines = vec![
        format!(
            "{} messages · {} parts · {} tool calls · {} diffs · {}",
            stats.messages,
            stats.parts,
            stats.tool_calls,
            stats.diffs,
            human_duration(stats.duration_ms)
        ),
        format!("Size: {}", human_bytes(preview.bytes)),
    ];
    if preview.redaction.total == 0 {
        lines.push(String::from("Redactions: none found"));
    } else {
        let detail = preview
            .redaction
            .counts
            .iter()
            .filter(|(_, count)| **count > 0)
            .map(|(kind, count)| format!("{kind} {count}"))
            .collect::<Vec<_>>()
            .join(", ");
        lines.push(format!(
            "Redactions: {} total ({detail})",
            preview.redaction.total
        ));
    }
    lines.push(if preview.includes_reasoning {
        String::from("Reasoning: included")
    } else {
        String::from("Reasoning: not included")
    });
    lines.push(format!(
        "Tool outputs truncated: {}",
        preview.truncated_tool_outputs
    ));
    lines.push(format!(
        "Attachments omitted: {}",
        preview.omitted_attachments
    ));
    lines
}

pub fn receipt_lines(receipt: &SessionExportReceipt) -> Vec<String> {
    let mut lines = vec![
        format!("Export id: {}", receipt.id),
        format!("Expires: {}", short_date(&receipt.expires_at)),
    ];
    if receipt.replayed {
        lines.push(String::from("This share already existed and was reused."));
    }
    if receipt.injection_suspected {
        lines.push(String::from(
            "Warning: possible prompt injection was detected in this content.",
        ));
    }
    lines.push(String::from(
        "Recipients can view it in the admin console or in their shared with me list in /exports.",
    ));
    lines
}

#[cfg(test)]
#[path = "session_export_tests.rs"]
mod tests;
