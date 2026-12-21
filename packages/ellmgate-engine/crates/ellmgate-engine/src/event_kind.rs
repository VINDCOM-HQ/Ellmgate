#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Visibility {
    Public,
    Internal,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Scope {
    Workspace,
    Broadcast,
}

macro_rules! event_kinds {
    ($($variant:ident => $name:literal, $visibility:ident, $scope:ident;)+) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
        pub enum EventKind {
            $($variant,)+
        }

        impl EventKind {
            pub const ALL: &'static [EventKind] = &[$(Self::$variant,)+];

            pub const fn name(self) -> &'static str {
                match self {
                    $(Self::$variant => $name,)+
                }
            }

            pub const fn visibility(self) -> Visibility {
                match self {
                    $(Self::$variant => Visibility::$visibility,)+
                }
            }

            pub const fn scope(self) -> Scope {
                match self {
                    $(Self::$variant => Scope::$scope,)+
                }
            }
        }
    };
}

event_kinds! {
    StreamOpened => "stream.opened", Public, Workspace;
    StreamResyncRequired => "stream.resync_required", Public, Workspace;
    UsageStatusChanged => "usage.status.changed", Public, Broadcast;
    ProvisioningChanged => "provisioning.changed", Public, Broadcast;
    SignInExpired => "sign_in.expired", Public, Broadcast;
    ConsoleHeartbeatRefused => "console.heartbeat.refused", Public, Workspace;
    SettingsChanged => "settings.changed", Public, Workspace;
    WorkspaceInstructionsSynced => "workspace.instructions.synced", Public, Workspace;
    WorkspaceChanged => "workspace.changed", Public, Workspace;
    WorkspaceFileChanged => "workspace.file.changed", Public, Workspace;
    SessionOpened => "session.opened", Public, Workspace;
    SessionChanged => "session.changed", Public, Workspace;
    SessionRemoved => "session.removed", Public, Workspace;
    SessionActivityChanged => "session.activity.changed", Public, Workspace;
    TurnFinished => "session.turn.finished", Public, Workspace;
    TurnFailed => "session.turn.failed", Public, Workspace;
    ContextCompacted => "session.context.compacted", Public, Workspace;
    SessionDlpRedacted => "session.dlp.redacted", Public, Workspace;
    SessionAttachmentsOmitted => "session.attachments.omitted", Public, Workspace;
    SessionBudgetWarned => "session.budget.warned", Public, Workspace;
    PolicyBlocked => "session.policy_blocked", Public, Workspace;
    SessionSecretDetected => "session.secret.detected", Public, Workspace;
    BackgroundTaskFinished => "session.background_task.finished", Public, Workspace;
    BackgroundTaskFailed => "session.background_task.failed", Public, Workspace;
    MessageChanged => "message.changed", Public, Workspace;
    MessageDeleted => "message.deleted", Public, Workspace;
    MessageBlockChanged => "message.block.changed", Public, Workspace;
    MessageBlockDeleted => "message.block.deleted", Public, Workspace;
    ApprovalRequested => "approval.requested", Public, Workspace;
    ApprovalResolved => "approval.resolved", Public, Workspace;
    QuestionRequested => "question.requested", Public, Workspace;
    QuestionAnswered => "question.answered", Public, Workspace;
    QuestionDismissed => "question.dismissed", Public, Workspace;
    PlanChanged => "session.plan.changed", Public, Workspace;
    TerminalCreated => "terminal.created", Public, Workspace;
    TerminalChanged => "terminal.changed", Public, Workspace;
    TerminalExited => "terminal.exited", Public, Workspace;
    TerminalDeleted => "terminal.deleted", Public, Workspace;
    WorktreeCreated => "worktree.created", Public, Workspace;
    WorktreeCreationFailed => "worktree.creation.failed", Public, Workspace;
    McpAuthorizationRequired => "mcp_server.authorization.required", Public, Workspace;
    ClientCommandRequested => "client.command.requested", Public, Workspace;
    EnterprisePermissionAllowed => "enterprise.permission.allowed", Internal, Workspace;
    EnterprisePermissionDenied => "enterprise.permission.denied", Internal, Workspace;
    EnterprisePermissionApproved => "enterprise.permission.approved", Internal, Workspace;
    EnterprisePermissionRejected => "enterprise.permission.rejected", Internal, Workspace;
    EnterprisePermissionAutoApproveBlocked => "enterprise.permission.auto_approve_blocked", Internal, Workspace;
    EnterpriseShellExecuted => "enterprise.shell.executed", Internal, Workspace;
    EnterpriseToolCallExecuted => "enterprise.tool_call.executed", Internal, Workspace;
    AgentPermissionDenied => "agent.permission.denied", Internal, Workspace;
    PolicyRepeatedBlock => "policy.repeated_block", Internal, Workspace;
    ElevatedExecutionRefused => "execution.elevated_refused", Internal, Workspace;
    ElevatedExecutionSession => "execution.elevated_session", Internal, Workspace;
    HarnessAudit => "harness.audit", Internal, Workspace;
    HarnessTriggerRan => "harness.trigger.ran", Public, Workspace;
    ImprovementProgress => "improvement.progress", Public, Workspace;
}

impl EventKind {
    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL.iter().copied().find(|kind| kind.name() == name)
    }

    #[cfg(test)]
    pub fn public_names() -> Vec<&'static str> {
        Self::ALL
            .iter()
            .filter(|kind| kind.visibility() == Visibility::Public)
            .map(|kind| kind.name())
            .collect()
    }
}

#[cfg(test)]
#[path = "event_kind_tests.rs"]
mod tests;
