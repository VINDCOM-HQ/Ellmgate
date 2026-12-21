use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;

use ellmgate_client::ProvisionOutcome;
use ellmgate_engine_api::EngineEvent;
use ellmgate_engine_api::approval::{ApprovalDecisionKind, ApprovalRequest, QuestionPrompt};
use ellmgate_engine_api::catalog::{
    AgentMode, AgentProfile, ProviderInfo, SlashCommand, SlashCommandSource,
};
use ellmgate_engine_api::message::SessionMessage;
use ellmgate_engine_api::session::{AgentSession, BackgroundProcess, Checkpoint};
use ellmgate_tui_core::config::{AuthConfig, IdpType};
use ellmgate_tui_core::enterprise::{EnterpriseAuth, NoOpEnterpriseAuth};
use ellmgate_tui_core::state::{AuthState, ConfigState};
use ellmgate_tui_core::tokens::UserTokens;
use ratatui::crossterm::event::{
    Event, KeyCode, KeyEventKind, KeyModifiers, MouseButton, MouseEventKind,
};
use tui_textarea::TextArea;

use crate::dialog::{
    ConfirmAction, ConfirmState, ExportState, LoginState, Overlay, PickerItem, PickerOutcome,
    PickerState, PromptAction, PromptState,
};
use crate::mcp::McpInventory;
use crate::mcp::authorisation::McpAuthorizationRefusal;
use crate::mcp::revocation::McpRevocationRefusal;
use crate::prefs::Prefs;
use crate::question::QuestionState;
use crate::shell::ShellState;
use crate::theme::Theme;
use crate::transcript::Transcript;
use tokio::sync::mpsc::UnboundedSender;

use composer::{combine_mentions, new_composer};
use mentions::split_line_range;
#[cfg(test)]
use mentions::{is_sensitive_path, parse_file_mentions};
use session_nav::read_git_branch;

pub struct ModelEntry {
    pub provider_id: String,
    pub model_id: String,
    pub context_limit: Option<u64>,
    pub variants: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ListKind {
    Agents,
    Skills,
    Memory,
    Status,
    Recovery,
    KillAgents,
    Drafts,
    StatusConfig,
    BackgroundProcesses,
    Lessons,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListRow {
    pub id: String,
    pub label: String,
    pub detail: String,
    pub accent: Option<String>,
}

impl From<(String, String, String)> for ListRow {
    fn from((id, label, detail): (String, String, String)) -> Self {
        Self {
            id,
            label,
            detail,
            accent: None,
        }
    }
}

const STATUS_ITEMS: &[(&str, &str)] = &[
    ("session", "Session id"),
    ("model", "Model name"),
    ("agent", "Agent name"),
    ("ctx", "Context gauge"),
    ("tokens", "Token count"),
    ("cost", "Spend"),
];

pub const COMPACTED_NOTICE: &str = "Earlier messages were summarised to make room.";
pub const AUTO_COMPACTION_OFF_LABEL: &str = "auto-compaction off (set by your organisation)";

pub struct Toast {
    pub text: String,
    ticks_left: u8,
}

const TOAST_TICKS: u8 = 12;
const TRANSCRIPT_PAGE_LINES: usize = 10;
const DRAFTS_CAP: usize = 50;
pub const DRAFTS_TITLE: &str = "drafts · Enter restores · Ctrl+D deletes";
const HISTORY_CAP: usize = 200;
const MCP_WATCH_REFRESH_TICKS: u32 = 20;
const MCP_BACKGROUND_REFRESH_TICKS: u32 = 120;
const TICK_MS: u64 = 250;

pub struct McpInventoryPoll {
    ticks_until_poll: u32,
    interval_ticks: u32,
    refresh_due: bool,
    load_in_flight: bool,
}

impl Default for McpInventoryPoll {
    fn default() -> Self {
        Self::every(MCP_WATCH_REFRESH_TICKS)
    }
}

impl McpInventoryPoll {
    fn every(interval_ticks: u32) -> Self {
        Self {
            ticks_until_poll: interval_ticks,
            interval_ticks,
            refresh_due: false,
            load_in_flight: false,
        }
    }

    fn background() -> Self {
        Self::every(MCP_BACKGROUND_REFRESH_TICKS)
    }

    fn advance(&mut self) {
        self.ticks_until_poll = self.ticks_until_poll.saturating_sub(1);
        if self.ticks_until_poll == 0 {
            self.refresh_due = true;
        }
    }

    fn is_due(&self) -> bool {
        self.refresh_due && !self.load_in_flight
    }

    fn note_load_issued(&mut self) {
        self.refresh_due = false;
        self.load_in_flight = true;
        self.hold_off_until_next_interval();
    }

    fn note_inventory_seen(&mut self) {
        self.load_in_flight = false;
        self.refresh_due = false;
        self.hold_off_until_next_interval();
    }

    fn hold_off_until_next_interval(&mut self) {
        self.ticks_until_poll = self.interval_ticks;
    }
}

pub struct McpAuthorizationWatch {
    server_name: String,
    ticks_left: u32,
    return_cooldown: u32,
    sign_in_completed: bool,
    poll: McpInventoryPoll,
}

impl McpAuthorizationWatch {
    fn new(server_name: String, expires_in_ms: u64) -> Self {
        let ticks = expires_in_ms.div_ceil(TICK_MS).max(1);
        Self {
            server_name,
            ticks_left: u32::try_from(ticks).unwrap_or(u32::MAX),
            return_cooldown: 0,
            sign_in_completed: false,
            poll: McpInventoryPoll::default(),
        }
    }

    fn accepts_a_refresh(&self) -> bool {
        self.return_cooldown == 0
    }

    fn advance(&mut self) {
        self.return_cooldown = self.return_cooldown.saturating_sub(1);
        self.ticks_left = self.ticks_left.saturating_sub(1);
        self.poll.advance();
    }

    fn has_lapsed(&self) -> bool {
        self.ticks_left == 0
    }

    fn note_load_issued(&mut self) {
        self.poll.note_load_issued();
        self.return_cooldown = MCP_WATCH_REFRESH_TICKS;
    }

    fn note_inventory_seen(&mut self) {
        self.poll.note_inventory_seen();
        self.return_cooldown = MCP_WATCH_REFRESH_TICKS;
    }

    fn note_sign_in_completed(&mut self) {
        self.sign_in_completed = true;
    }
}

#[derive(Clone)]
pub enum PermissionStage {
    Ask,
    ConfirmAlways,
    Reject { input: String },
}
const NOTIF_CAP: usize = 50;

pub struct Notification {
    pub text: String,
    pub read: bool,
}

pub struct RetryStatus {
    pub attempt: u64,
    pub message: String,
    pub next_ms: Option<u64>,
}

#[derive(Default)]
pub struct ReverseSearch {
    pub query: String,
    pub index: usize,
}

pub struct TaskStat {
    pub id: String,
    pub messages: usize,
    pub tokens: u64,
    pub cost: f64,
}

impl TaskStat {
    pub fn from_messages(id: String, messages: &[SessionMessage]) -> Self {
        let replies = || {
            messages.iter().filter_map(|message| match message {
                SessionMessage::Assistant(reply) => Some(reply),
                SessionMessage::User(_) => None,
            })
        };
        let tokens = replies().map(|reply| reply.usage.output_tokens).sum();
        let cost = replies().map(|reply| reply.cost).sum();
        Self {
            id,
            messages: messages.len(),
            tokens,
            cost,
        }
    }
}

fn human_tokens(count: u64) -> String {
    if count >= 1_000_000 {
        format!("{:.1}M", count as f64 / 1_000_000.0)
    } else if count >= 1_000 {
        format!("{:.1}k", count as f64 / 1_000.0)
    } else {
        count.to_string()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConnState {
    Connecting,
    Connected,
    Disconnected,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Focus {
    Sessions,
    Transcript,
    Composer,
}

mod agents_md_notice;
mod attachment_notice;
mod auth;
mod background_processes;
pub use background_processes::{BACKGROUND_PROCESS_ALREADY_ENDED, NO_BACKGROUND_PROCESSES};
mod budget_notice;
mod command_usage;
mod commands_run;
pub use auth::SIGN_IN_NOT_ACCEPTED_MESSAGE;
pub use device_sign_in::SIGN_IN_CANCELLED;
mod composer;
mod device_sign_in;
mod dialogs;
mod elevated_banner;
mod harness_events;
pub use harness_events::{HarnessEffect, HarnessEvent, IMPROVEMENT_UNAVAILABLE_NOTICE};
mod harness_state;
pub use harness_state::WaitingCard;
mod attention;
mod background_requests;
mod improvement;
pub use improvement::{
    IMPROVE_USAGE, IMPROVEMENT_NOT_OFFERED_NOTICE, IMPROVEMENT_RUNNING_NOTICE,
    IMPROVEMENT_SUB_AGENT_NOTICE, LESSONS_TITLE, lesson_row,
};
mod sub_agent_tree;
pub use background_requests::{NOTHING_WAITING, PARKED_NOTICE};
pub use elevated_banner::{
    BannerTone, ELEVATED_ALLOW_TEXT, ELEVATED_APPROVE_TEXT, ELEVATED_BANNER_TITLE,
    ELEVATED_REFUSE_TEXT, ElevatedBanner, elevated_banner_for,
};
pub use sub_agent_tree::TREE_TITLE;
mod initial_sign_in;
mod local_data_notice;
mod local_sign_in;
mod mcp;
mod mentions;
mod model_availability;
mod overlay;
mod permission;
pub use permission::{
    PermissionOption, SESSION_CONFIRM_NOTE, options_for, session_confirm_heading,
    session_option_label, session_patterns,
};
mod pickers;
mod policy_hold;
pub use policy_hold::{
    CONTINUE_PROMPT, HoldChoice, POLICY_HOLD_LABEL, POLICY_HOLD_TITLE, POLICY_STOP_TITLE,
    PolicyHoldView, RETRY_PROMPT, SEND_PAUSED_NOTICE,
};
mod policy_stop;
mod product_tagline;
mod questions;
mod security_notice;
mod selection;
mod server_events;
mod session_cost;
mod session_error;
mod session_expiry;
mod session_exports;
pub use session_cost::NO_COST_YET;
mod session_nav;
mod shell_mode;
mod startup;
mod status_panel;
pub use status_panel::ENGINE_ROW_PREFIX;
mod vim;
mod wait_status;

pub use wait_status::{TICK_INTERVAL, wait_label};

pub use model_availability::{
    AVAILABILITY_RETRY_TICKS, AvailabilityTone, MODELS_AVAILABLE_AGAIN_NOTICE,
    ModelAvailabilityNotice, ModelAvailabilityView, ModelUnavailable,
};
pub use session_expiry::{
    ABSOLUTE_TIMEOUT_LABEL, FRESH_SIGN_IN_LABEL, IDLE_TIMEOUT_LABEL, SEND_HELD_NOTICE,
    SESSION_ENDED_LABEL, SIGNED_IN_AGAIN_NOTICE, SessionExpiryView,
};
pub use session_exports::{SESSION_EXPORT_COMMANDS, SessionExportEffect, SessionExportEvent};
pub use startup::StartupOptions;

pub enum AppEvent {
    Input(Event),
    Tick,
    Server(EngineEvent),
    Conn(ConnState),
    Sessions(Vec<AgentSession>),
    TranscriptLoaded(String, Vec<SessionMessage>),
    QuestionsLoaded {
        session_id: String,
        revision: u64,
        prompts: Vec<QuestionPrompt>,
    },
    QuestionDelivered {
        request_id: String,
        accepted: bool,
    },
    LoadFailed(String),
    SessionCreated(AgentSession),
    SessionCreateFailed(String),
    StartupSessionLoaded(AgentSession),
    StartupSessionFailed(String),
    Providers(Vec<ProviderInfo>),
    FileMatches(String, Vec<String>),
    Checkpoints(String, Vec<Checkpoint>),
    Commands(Vec<SlashCommand>),
    Agents(Vec<AgentProfile>),
    Resources(Vec<String>),
    EngineConfig(ellmgate_engine_api::settings::EffectiveSettings),
    ListLoaded(ListKind, Vec<ListRow>),
    TaskStats(String, u64, Vec<TaskStat>),
    ChildCalls(String, Vec<(String, String)>),
    ShellOpened(String, UnboundedSender<String>),
    ShellOutput(String),
    ShellClosed,
    Toast(String),
    LocalDataNotice(Vec<ellmgate_engine_api::recovery_notice::RecoveryNotice>),
    RequeueMessage(String),
    SteerDone,
    PromptSendFailed(String, String),
    ShellSendFailed(String, String),
    RunCommandFailed(String, String, String),
    McpInventory(Box<McpInventory>),
    McpAuthorizationLaunched {
        server_name: String,
        expires_in_ms: u64,
    },
    McpAuthorizationRefused {
        server_name: String,
        refusal: McpAuthorizationRefusal,
    },
    McpCredentialRevoked {
        server_name: String,
        nothing_stored: bool,
    },
    McpRevocationRefused {
        server_name: String,
        refusal: McpRevocationRefusal,
    },
    BootAuth,
    AuthConfigResolved(Option<Box<AuthConfig>>),
    ConfigUnavailable(String),
    AuthUrl(String),
    DeviceCodePrompt(ellmgate_tui_core::enterprise::DeviceCodePrompt),
    AuthSucceeded(Box<UserTokens>),
    AuthFailed(String),
    LocalSignInRequired(Option<String>),
    LocalSignInReply(ellmgate_tui_core::local_sign_in::LocalOutcome),
    RefreshTick,
    ReauthRequired,
    RuntimeSessionExpired(ellmgate_client::ExpiryReason),
    RuntimeReauthenticationRequired,
    ModelRefused(ellmgate_client::TurnRefusal),
    ConfigProvisioned(ProvisionOutcome),
    ConfigRefreshTick,
    ConfigRefreshed(ProvisionOutcome),
    CatalogInvalidated,
    UsageBlocked(crate::usage_block::UsageBlock),
    UsageUnblocked,
    Shutdown,
    OpenEditorFile(String),
    SessionDiff(String, Vec<(String, u64, u64)>),
    LiveBusyChecked(String, bool),
    SessionExport(SessionExportEvent),
    SessionApprovalRefused(String),
    PolicyHoldRefused(String),
    SessionRefreshed(AgentSession),
    PolicyHoldAcknowledged {
        session_id: String,
        retry: bool,
    },
    PolicyHoldAcknowledgeFailed(String),
    EngineUpdateRequired,
    BackgroundProcesses {
        session_id: String,
        processes: Vec<BackgroundProcess>,
    },
    BackgroundProcessesFailed(String),
    BackgroundProcessStopped {
        session_id: String,
    },
    BackgroundProcessStopFailed {
        session_id: String,
        gone: bool,
    },
    Harness(HarnessEvent),
}

pub enum Effect {
    LoadTranscript(String),
    LoadQuestions(String),
    CreateSession,
    LoadStartupSession(String),
    ProvisionConfig,
    RefreshConfig,
    ReloadCatalog,
    SignOutUser,
    ForgetStoredSignIn {
        then_login: bool,
    },
    FindFiles {
        query: String,
    },
    ForkSession {
        session_id: String,
        message_id: Option<String>,
    },
    DeleteSession {
        session_id: String,
    },
    SessionExport(SessionExportEffect),
    SummarizeSession {
        session_id: String,
        provider: String,
        model: String,
    },
    RenameSession {
        session_id: String,
        title: String,
    },
    RevertSession {
        session_id: String,
        message_id: String,
    },
    UnrevertSession {
        session_id: String,
    },
    LoadCheckpoints {
        session_id: String,
    },
    LoadTaskStats {
        session_id: String,
        children: Vec<String>,
        epoch: u64,
    },
    LoadChildCalls {
        session_id: String,
        children: Vec<String>,
    },
    CreateCheckpoint {
        session_id: String,
        message_id: String,
        name: String,
    },
    RestoreCheckpoint {
        session_id: String,
        checkpoint_id: String,
    },
    DeleteCheckpoint {
        session_id: String,
        checkpoint_id: String,
    },
    AbortSession {
        session_id: String,
    },
    SendPrompt {
        session_id: String,
        text: String,
        model: Option<(String, String)>,
        agent: Option<String>,
        variant: Option<String>,
        mentions: Vec<String>,
    },
    Steer {
        session_id: String,
        text: String,
        model: Option<(String, String)>,
        agent: Option<String>,
        variant: Option<String>,
    },
    RunSessionShell {
        session_id: String,
        command: String,
        model: Option<(String, String)>,
        agent: Option<String>,
        variant: Option<String>,
    },
    RespondPermission {
        session_id: String,
        permission_id: String,
        decision: ApprovalDecisionKind,
        message: Option<String>,
    },
    AnswerQuestion {
        request_id: String,
        answers: Vec<Vec<String>>,
    },
    RejectQuestion {
        request_id: String,
    },
    RunCommand {
        session_id: String,
        command: String,
        arguments: String,
        mentions: Vec<String>,
    },
    LoadList(ListKind),
    LoadMcpInventory,
    McpAuthorize {
        name: String,
    },
    McpRevokeCredential {
        name: String,
    },
    MemoryForget {
        id: String,
    },
    OpenShell,
    CloseShell {
        pty_id: String,
    },
    CopyToClipboard {
        text: String,
    },
    SetMouseCapture(bool),
    ExportTranscript {
        path: String,
        markdown: String,
        open_after: bool,
    },
    SavePrefs {
        contents: String,
    },
    SaveHistory(String),
    SaveDrafts(String),
    ResolveAuth,
    StartEnterpriseLogin,
    CancelEnterpriseLogin,
    SubmitLocalSignIn(ellmgate_tui_core::local_sign_in::LocalStep),
    RefreshTokens,
    RefreshSession {
        session_id: String,
    },
    AcknowledgePolicyHold {
        session_id: String,
        retry: bool,
    },
    LoadBackgroundProcesses {
        session_id: String,
    },
    StopBackgroundProcess {
        session_id: String,
        process_id: String,
    },
    Harness(HarnessEffect),
}

pub struct AppState {
    pub conn: ConnState,
    pub sessions: Vec<AgentSession>,
    pub selected: usize,
    pub new_session_row: bool,
    pub focus: Focus,
    pub transcript: Option<Transcript>,
    pub composer: TextArea<'static>,
    pub theme: Theme,
    pub theme_name: String,
    pub no_color: bool,
    pub enterprise_auth: Arc<dyn EnterpriseAuth>,
    pub auth_config: Option<AuthConfig>,
    pub auth_state: AuthState,
    pub config_state: ConfigState,
    pub attach_mode: bool,
    pub session_expiry: Option<ellmgate_client::ExpiryReason>,
    pub model_availability: Option<ModelAvailabilityNotice>,
    pub configured_model: Option<String>,
    pub fatal: Option<String>,
    pub reauth_pending: bool,
    pub fresh_sign_in_required: bool,
    pub last_sign_in_was_fresh: bool,
    pub pending_fork: Option<Option<String>>,
    pub show_tool_details: bool,
    pub mouse_capture_enabled: bool,
    pub animations_enabled: bool,
    pub accessibility: bool,
    pub terminal_title: bool,
    pub diff_wrap: bool,
    pub conceal_code: bool,
    pub show_thinking: bool,
    pub show_timestamps: bool,
    pub show_scrollbar: bool,
    pub vcs_branch: Option<String>,
    pub vcs_branch_dir: Option<String>,
    pub vcs_branch_frame: usize,
    pub session_diff: Vec<(String, u64, u64)>,
    pub permissions: VecDeque<ApprovalRequest>,
    pub permission_stage: PermissionStage,
    pub permission_selected: usize,
    pub questions: VecDeque<QuestionState>,
    question_revision: u64,
    pub overlay: Option<Overlay>,
    pub models: Vec<ModelEntry>,
    pub providers: Vec<(String, String)>,
    pub providers_loaded: bool,
    pub server_commands: Vec<SlashCommand>,
    pub agents: Vec<AgentProfile>,
    pub mcp: Option<McpInventory>,
    mcp_watch: Option<McpAuthorizationWatch>,
    mcp_panel_poll: McpInventoryPoll,
    mcp_background_poll: McpInventoryPoll,
    pub selected_model: Option<(String, String)>,
    pub selected_variant: Option<String>,
    pub selected_agent: Option<String>,
    pub file_query: Option<String>,
    pub file_matches: Vec<String>,
    pub at_agents: Vec<String>,
    pub at_resources: Vec<String>,
    pub at_line_range: Option<String>,
    file_frecency: HashMap<String, u32>,
    frecency_counter: u32,
    pub resources: Vec<String>,
    pub file_selected: usize,
    pub slash_query: Option<String>,
    pub slash_matches: Vec<(String, String, String)>,
    pub slash_selected: usize,
    pub toast: Option<Toast>,
    pub usage_block: Option<crate::usage_block::UsageBlock>,
    pub auto_compaction_off_by_organisation: bool,
    pub prefs: Prefs,
    pub shell: Option<ShellState>,
    pub shell_mode: bool,
    pub show_sidebar: bool,
    pub sidebar_initialized: bool,
    pub should_suspend: bool,
    pub editor_request: Option<String>,
    pub editor_file: Option<String>,
    pub vim_enabled: bool,
    pub vim_normal: bool,
    pub vim_visual: bool,
    vim_pending: Option<char>,
    pub reverse_search: Option<ReverseSearch>,
    pending_prompt: Option<String>,
    pending_command: Option<(String, String, Vec<String>)>,
    pending_attachments: Vec<String>,
    busy_since: HashMap<String, std::time::Instant>,
    last_activity: Option<std::time::Instant>,
    was_busy: bool,
    busy: HashSet<String>,
    task_stats_epoch: u64,
    spinner_frame: usize,
    last_copy_frame: Option<usize>,
    last_plan_switch: Option<String>,
    pending_child_calls: Vec<String>,
    pub prompt_history: Vec<String>,
    history_index: Option<usize>,
    message_queue: Vec<String>,
    steering: bool,
    pub saved_drafts: Vec<String>,
    pub history_dirty: bool,
    pub drafts_dirty: bool,
    pub sensitive_scope: Option<crate::prefs::SensitiveScope>,
    paste_expansions: Vec<(String, String)>,
    notifications: Vec<Notification>,
    notified_ids: HashSet<String>,
    retry: Option<RetryStatus>,
    loading: Option<String>,
    pending: Vec<EngineEvent>,
    rewind_armed: bool,
    quit_armed: bool,
    focus_composer_next: bool,
    pub events_seen: u64,
    pub last_event: Option<String>,
    pub should_quit: bool,
    pub runtime_started: bool,
    pub session_export_policy: Option<ellmgate_client::SessionExportPolicy>,
    last_answered_permission: Option<ApprovalRequest>,
    policy_hold_choice: HoldChoice,
    policy_hold_hidden: Option<String>,
    policy_hold_acknowledging: Option<String>,
    policy_hold_refused: Option<String>,
    policy_stop_dismissed: Option<String>,
    execution: Option<ellmgate_engine_api::settings::ExecutionStatus>,
    startup: startup::StartupState,
    harness: harness_state::HarnessState,
}

const SESSION_PLACEHOLDER: &str =
    "Type a message  ·  Enter send  ·  Shift+Enter or Ctrl+J newline  ·  / commands";

mod core_1;
mod core_2;
mod core_3;
mod core_events;
impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests;
