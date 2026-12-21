use axum::routing::{MethodFilter, MethodRouter, on};

use crate::AppState;

mod catalog;
mod improvements;
mod interactions;
mod messages;
mod outcome;
mod policy;
mod providers;
mod recovery_notices;
mod rewind;
mod sub_agent_status;
mod sub_agents;
mod system;
mod terminals;
mod trigger_results;
mod turns;
mod workspaces;

fn system_routes(operation: &str, filter: MethodFilter) -> Option<MethodRouter<AppState>> {
    Some(match operation {
        "getSystemHealth" => on(filter, system::get_system_health),
        "getSystemVersion" => on(filter, system::get_system_version),
        "getSystemDiagnostics" => on(filter, system::get_system_diagnostics),
        "listDeviceReports" => on(filter, system::list_device_reports),
        "claimRecoveryNotices" => on(filter, recovery_notices::claim_recovery_notices),
        "getEffectiveSettings" => on(filter, system::get_effective_settings),
        "streamAllEvents" => on(filter, crate::event::stream_all_events),
        "streamWorkspaceEvents" => on(filter, crate::event::stream_workspace_events),
        "listProviders" => on(filter, providers::list_providers),
        "listTools" => on(filter, catalog::list_tools),
        "listSlashCommands" => on(filter, catalog::list_slash_commands),
        "listAgentProfiles" => on(filter, catalog::list_agent_profiles),
        "listSkills" => on(filter, catalog::list_skills),
        "sendClientCommand" => on(filter, crate::tui::send_client_command),
        _ => return None,
    })
}

fn workspace_routes(operation: &str, filter: MethodFilter) -> Option<MethodRouter<AppState>> {
    Some(match operation {
        "listWorkspaces" => on(filter, workspaces::list_workspaces),
        "getCurrentWorkspace" => on(filter, workspaces::get_current_workspace),
        "updateWorkspace" => on(filter, workspaces::update_workspace),
        "getWorkspacePaths" => on(filter, workspaces::get_workspace_paths),
        "getWorkspaceVcs" => on(filter, workspaces::get_workspace_vcs),
        "listWorkspaceEntries" => on(filter, workspaces::list_workspace_entries),
        "readWorkspaceFile" => on(filter, workspaces::read_workspace_file),
        "listWorkspaceChanges" => on(filter, workspaces::list_workspace_changes),
        "searchWorkspaceText" => on(filter, workspaces::search_workspace_text),
        "searchWorkspaceFiles" => on(filter, workspaces::search_workspace_files),
        "listWorktrees" => on(filter, workspaces::list_worktrees),
        "createWorktree" => on(filter, workspaces::create_worktree),
        "deleteWorktree" => on(filter, workspaces::delete_worktree),
        "resetWorktree" => on(filter, workspaces::reset_worktree),
        "getWorkspaceInstructions" => on(filter, workspaces::get_workspace_instructions),
        "listMcpResources" => on(filter, crate::mcp_client::resources),
        "listMcpServers" => on(filter, crate::mcp_client::status),
        "getMcpInventory" => on(filter, crate::mcp_client::inventory),
        "startMcpServerAuthorization" => on(filter, crate::mcp_authorization::authorize),
        "getMcpServerAuthorization" => on(filter, crate::mcp_authorization::authorization_status),
        "revokeMcpCredential" => on(filter, crate::mcp_revocation::revoke),
        _ => return None,
    })
}

fn session_routes(operation: &str, filter: MethodFilter) -> Option<MethodRouter<AppState>> {
    use crate::session as sessions;
    Some(match operation {
        "listSessions" => on(filter, sessions::list_sessions),
        "searchSessions" => on(filter, sessions::search_sessions),
        "createSession" => on(filter, sessions::create_session_handler),
        "listSessionActivity" => on(filter, sessions::list_session_activity),
        "getSession" => on(filter, sessions::get_session),
        "updateSession" => on(filter, sessions::update_session),
        "deleteSession" => on(filter, sessions::delete_session),
        "listChildSessions" => on(filter, sessions::list_child_sessions),
        "listSubAgents" => on(filter, sub_agents::list_sub_agents),
        "listTriggerResults" => on(filter, trigger_results::list_trigger_results),
        "forkSession" => on(filter, sessions::fork_session),
        "cancelTurn" => on(filter, sessions::cancel_turn),
        "getSessionPlan" => on(filter, sessions::get_session_plan),
        "listSessionChanges" => on(filter, sessions::list_session_changes),
        "rewindSession" => on(filter, rewind::rewind_session),
        "previewRewind" => on(filter, rewind::preview_rewind),
        "undoRewind" => on(filter, rewind::undo_rewind),
        "listCheckpoints" => on(filter, crate::checkpoint::list_checkpoints),
        "createCheckpoint" => on(filter, crate::checkpoint::create_checkpoint),
        "restoreCheckpoint" => on(filter, crate::checkpoint::restore_checkpoint),
        "deleteCheckpoint" => on(filter, crate::checkpoint::delete_checkpoint),
        "listMessages" => on(filter, messages::list_messages),
        "getMessage" => on(filter, messages::get_message),
        "replaceMessageBlock" => on(filter, messages::replace_message_block),
        "deleteMessageBlock" => on(filter, messages::delete_message_block),
        "acknowledgePolicyHold" => on(filter, policy::acknowledge_policy_hold),
        "listBackgroundProcesses" => on(filter, policy::list_background_processes),
        "stopBackgroundProcess" => on(filter, policy::stop_background_process),
        _ => return None,
    })
}

fn turn_routes(operation: &str, filter: MethodFilter) -> Option<MethodRouter<AppState>> {
    Some(match operation {
        "startTurn" => on(filter, turns::start_turn),
        "startImprovement" => on(filter, improvements::start_improvement),
        "steerTurn" => on(filter, turns::steer_turn),
        "runSlashCommand" => on(filter, turns::run_slash_command),
        "runShellCommand" => on(filter, turns::run_shell_command),
        "compactSession" => on(filter, turns::compact_session),
        "listApprovalRequests" => on(filter, interactions::list_approval_requests),
        "decideApproval" => on(filter, interactions::decide_approval),
        "listQuestions" => on(filter, interactions::list_questions),
        "answerQuestion" => on(filter, interactions::answer_question),
        "dismissQuestion" => on(filter, interactions::dismiss_question),
        _ => return None,
    })
}

fn device_routes(operation: &str, filter: MethodFilter) -> Option<MethodRouter<AppState>> {
    use crate::session_export::routes as exports;
    Some(match operation {
        "previewSessionExport" => on(filter, exports::export_preview),
        "createSessionExport" => on(filter, exports::export_create),
        "listSessionExports" => on(filter, exports::export_list),
        "getSessionExportPolicy" => on(filter, exports::export_policy),
        "searchSessionExportAudience" => on(filter, exports::export_audience),
        "revokeSessionExport" => on(filter, exports::export_revoke),
        "listMemories" => on(filter, crate::memory::list_memories),
        "getMemoryDigest" => on(filter, crate::memory::get_memory_digest),
        "getMemoryStatus" => on(filter, crate::memory::get_memory_status),
        "recallMemories" => on(filter, crate::memory::recall_memories),
        "forgetMemory" => on(filter, crate::memory::forget_memory),
        "listLessons" => on(filter, crate::lessons::routes::list_lessons),
        "clearLessons" => on(filter, crate::lessons::routes::clear_lessons),
        "deleteLesson" => on(filter, crate::lessons::routes::delete_lesson),
        "keepLesson" => on(filter, crate::lessons::routes::keep_lesson),
        "discardLesson" => on(filter, crate::lessons::routes::discard_lesson),
        "listTerminals" => on(filter, terminals::list_terminals),
        "createTerminal" => on(filter, terminals::create_terminal),
        "getTerminal" => on(filter, terminals::get_terminal),
        "updateTerminal" => on(filter, terminals::update_terminal),
        "deleteTerminal" => on(filter, terminals::delete_terminal),
        "attachTerminal" => on(filter, crate::pty::pty_connect),
        "applyProvisioning" => on(filter, crate::provision::provision),
        "refreshProvisioning" => on(filter, crate::provision::refresh),
        "getDeviceEnrollment" => on(filter, crate::enrollment::routes::get_status),
        "startDeviceEnrollment" => on(filter, crate::enrollment::routes::start),
        "cancelDeviceEnrollment" => on(filter, crate::enrollment::routes::cancel),
        "completeDeviceEnrollment" => on(filter, crate::enrollment::routes::complete),
        "removeDeviceEnrollment" => on(filter, crate::enrollment::routes::delete),
        "getSignInStatus" => on(filter, crate::session_timeout::status),
        "getSignInSettings" => on(filter, crate::sign_in_settings::get),
        "setSignInCredential" => on(filter, crate::runtime_auth::update),
        "signOut" => on(filter, crate::runtime_auth::sign_out),
        "recordAuditEvents" => on(filter, crate::audit::client::record_audit_events),
        _ => return None,
    })
}

pub(super) fn handler(operation: &str, filter: MethodFilter) -> Option<MethodRouter<AppState>> {
    system_routes(operation, filter)
        .or_else(|| workspace_routes(operation, filter))
        .or_else(|| session_routes(operation, filter))
        .or_else(|| turn_routes(operation, filter))
        .or_else(|| device_routes(operation, filter))
}
