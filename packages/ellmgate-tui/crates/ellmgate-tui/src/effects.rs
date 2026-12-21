use ellmgate_client::{Client, TurnRequest};
use tokio::sync::mpsc;

use crate::auth_effects::{self, forget_session, runtime_bearer_failure};
use crate::list_loader::load_list;
use crate::state::{self, AppEvent, AppState, Effect};
use crate::{
    local_effects, runtime, session_export_effects, shell_effects, sign_in_audit, turn_refusal,
};

async fn reload_or_fail(
    client: &Client,
    tx: &mpsc::Sender<AppEvent>,
    session_id: String,
    ok: bool,
) {
    if ok && let Ok(messages) = client.messages(&session_id).await {
        let _ = tx
            .send(AppEvent::TranscriptLoaded(session_id.clone(), messages))
            .await;
        check_live_busy(client, tx, session_id).await;
    } else {
        let _ = tx.send(AppEvent::LoadFailed(session_id)).await;
    }
}

async fn check_live_busy(client: &Client, tx: &mpsc::Sender<AppEvent>, session_id: String) {
    if let Ok(live_busy) = client.live_busy_sessions().await {
        let busy = live_busy.contains(&session_id);
        let _ = tx.send(AppEvent::LiveBusyChecked(session_id, busy)).await;
    }
}

fn load_questions(client: &Client, tx: &mpsc::Sender<AppEvent>, session_id: String, revision: u64) {
    let client = client.clone();
    let tx = tx.clone();
    tokio::spawn(async move {
        if let Ok(prompts) = client.list_questions().await {
            let _ = tx
                .send(AppEvent::QuestionsLoaded {
                    session_id,
                    revision,
                    prompts,
                })
                .await;
        }
    });
}

pub(crate) fn run_effect(
    app: &mut AppState,
    client: &Client,
    tx: &mpsc::Sender<AppEvent>,
    effect: Effect,
) {
    match effect {
        Effect::ForgetStoredSignIn { then_login } => {
            forget_session(app);
            if then_login {
                run_effect(app, client, tx, Effect::StartEnterpriseLogin);
            }
        }
        Effect::LoadStartupSession(session_id) => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                let event = match client.get_session(&session_id).await {
                    Ok(session) => AppEvent::StartupSessionLoaded(session),
                    Err(_) => AppEvent::StartupSessionFailed(String::from(
                        "Could not open the requested session. Check the session ID and project directory.",
                    )),
                };
                let _ = tx.send(event).await;
            });
        }
        Effect::LoadQuestions(session_id) => {
            load_questions(client, tx, session_id, app.question_revision());
        }
        Effect::LoadTranscript(session_id) => {
            load_questions(client, tx, session_id.clone(), app.question_revision());
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                match client.messages(&session_id).await {
                    Ok(messages) => {
                        let _ = tx
                            .send(AppEvent::TranscriptLoaded(session_id.clone(), messages))
                            .await;
                        if let Ok(changes) = client.session_changes(&session_id).await {
                            let diff = changes
                                .into_iter()
                                .map(|change| (change.path, change.additions, change.deletions))
                                .collect();
                            let _ = tx
                                .send(AppEvent::SessionDiff(session_id.clone(), diff))
                                .await;
                        }
                        check_live_busy(&client, &tx, session_id).await;
                    }
                    Err(_) => {
                        let _ = tx.send(AppEvent::LoadFailed(session_id)).await;
                    }
                }
            });
        }
        Effect::CreateSession => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                let event = match client.create_session().await {
                    Ok(session) => AppEvent::SessionCreated(session),
                    Err(_) => {
                        AppEvent::SessionCreateFailed(String::from("Could not create session"))
                    }
                };
                let _ = tx.send(event).await;
            });
        }
        Effect::ProvisionConfig => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                let outcome = match client.provision_config().await {
                    Ok(outcome) => outcome,
                    Err(error) => {
                        tracing::error!("provision request failed: {error:?}");
                        ellmgate_client::ProvisionOutcome::Failed {
                            reason: String::from("unreachable"),
                            message: String::from(
                                "Could not reach the admin console to fetch your organisation's configuration.",
                            ),
                        }
                    }
                };
                let _ = tx.send(AppEvent::ConfigProvisioned(outcome)).await;
            });
        }
        Effect::RefreshConfig => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                if let Ok(outcome) = client.refresh_config().await {
                    let _ = tx.send(AppEvent::ConfigRefreshed(outcome)).await;
                }
            });
        }
        Effect::ReloadCatalog => {
            runtime::reload_catalog(client.clone(), tx.clone());
        }
        Effect::SignOutUser => {
            sign_in_audit::note(sign_in_audit::SIGNED_OUT);
            let runtime_client = client.clone();
            forget_session(app);
            let tx = tx.clone();
            tokio::spawn(async move {
                if let Err(error) = runtime_client
                    .end_session(ellmgate_client::SessionEnd::SignedOut)
                    .await
                {
                    let _ = tx.send(runtime_bearer_failure(error)).await;
                    return;
                }
                let _ = tx.send(AppEvent::BootAuth).await;
            });
        }
        Effect::AbortSession { session_id } => {
            let client = client.clone();
            tokio::spawn(async move {
                let _ = client.cancel_turn(&session_id).await;
            });
        }
        Effect::RevertSession {
            session_id,
            message_id,
        } => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                let ok = client
                    .rewind_session(&session_id, &message_id)
                    .await
                    .is_ok();
                reload_or_fail(&client, &tx, session_id, ok).await;
            });
        }
        Effect::UnrevertSession { session_id } => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                let ok = client.undo_rewind(&session_id).await.is_ok();
                reload_or_fail(&client, &tx, session_id, ok).await;
            });
        }
        Effect::LoadCheckpoints { session_id } => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                if let Ok(checkpoints) = client.list_checkpoints(&session_id).await {
                    let _ = tx
                        .send(AppEvent::Checkpoints(session_id, checkpoints))
                        .await;
                }
            });
        }
        Effect::LoadTaskStats {
            session_id,
            children,
            epoch,
        } => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                let mut stats = Vec::with_capacity(children.len());
                for child in children {
                    let messages = client.messages(&child).await.unwrap_or_default();
                    stats.push(state::TaskStat::from_messages(child, &messages));
                }
                let _ = tx.send(AppEvent::TaskStats(session_id, epoch, stats)).await;
            });
        }
        Effect::LoadChildCalls {
            session_id,
            children,
        } => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                let mut calls = Vec::new();
                for child in children {
                    if let Ok(messages) = client.messages(&child).await
                        && let Some(summary) = ellmgate_app_core::message_view::latest_tool_call(
                            &ellmgate_app_core::message_view::entries(messages),
                        )
                    {
                        calls.push((child, summary));
                    }
                }
                if !calls.is_empty() {
                    let _ = tx.send(AppEvent::ChildCalls(session_id, calls)).await;
                }
            });
        }
        Effect::CreateCheckpoint {
            session_id,
            message_id,
            name,
        } => {
            let client = client.clone();
            tokio::spawn(async move {
                let _ = client
                    .create_checkpoint(&session_id, &message_id, &name)
                    .await;
            });
        }
        Effect::RestoreCheckpoint {
            session_id,
            checkpoint_id,
        } => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                let ok = client
                    .restore_checkpoint(&session_id, &checkpoint_id)
                    .await
                    .is_ok();
                reload_or_fail(&client, &tx, session_id, ok).await;
            });
        }
        Effect::DeleteCheckpoint {
            session_id,
            checkpoint_id,
        } => {
            let client = client.clone();
            tokio::spawn(async move {
                let _ = client.delete_checkpoint(&session_id, &checkpoint_id).await;
            });
        }
        Effect::RenameSession { session_id, title } => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                if client.rename_session(&session_id, &title).await.is_ok()
                    && let Ok(sessions) = client.list_sessions().await
                {
                    let _ = tx.send(AppEvent::Sessions(sessions)).await;
                }
            });
        }
        Effect::ForkSession {
            session_id,
            message_id,
        } => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                let event = match client
                    .fork_session(&session_id, message_id.as_deref())
                    .await
                {
                    Ok(session) => AppEvent::SessionCreated(session),
                    Err(_) => AppEvent::SessionCreateFailed(String::from("Could not fork session")),
                };
                let _ = tx.send(event).await;
            });
        }
        Effect::DeleteSession { session_id } => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                let _ = client.delete_session(&session_id).await;
                if let Ok(sessions) = client.list_sessions().await {
                    let _ = tx.send(AppEvent::Sessions(sessions)).await;
                }
            });
        }
        Effect::SessionExport(effect) => session_export_effects::spawn(client, tx, effect),
        Effect::SummarizeSession {
            session_id,
            provider,
            model,
        } => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                if let Err(error) = client.compact_session(&session_id, &provider, &model).await {
                    turn_refusal::report_compaction_failure(&tx, &session_id, &error).await;
                }
            });
        }
        Effect::FindFiles { query } => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                if let Ok(matches) = client.find_files(&query).await {
                    let _ = tx.send(AppEvent::FileMatches(query, matches)).await;
                }
            });
        }
        Effect::SendPrompt {
            session_id,
            text,
            model,
            agent,
            variant,
            mentions,
        } => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                let request = TurnRequest {
                    text: &text,
                    model: model.as_ref().map(|(p, m)| (p.as_str(), m.as_str())),
                    agent: agent.as_deref(),
                    variant: variant.as_deref(),
                    mentions: &mentions,
                };
                if let Err(error) = client.start_turn(&session_id, &request).await {
                    let failed = AppEvent::PromptSendFailed(session_id.clone(), text);
                    turn_refusal::report_failure(&tx, &session_id, failed, &error).await;
                }
            });
        }
        Effect::Steer {
            session_id,
            text,
            model,
            agent,
            variant,
        } => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                let model_ref = model.as_ref().map(|(p, m)| (p.as_str(), m.as_str()));
                match client
                    .steer(
                        &session_id,
                        &text,
                        model_ref,
                        agent.as_deref(),
                        variant.as_deref(),
                    )
                    .await
                {
                    Ok(_) => {
                        let _ = tx.send(AppEvent::SteerDone).await;
                        let _ = tx
                            .send(AppEvent::Toast(String::from("Queued message injected")))
                            .await;
                    }
                    Err(error) => {
                        let failed = AppEvent::RequeueMessage(text);
                        turn_refusal::report_failure(&tx, &session_id, failed, &error).await;
                    }
                }
            });
        }
        Effect::RunSessionShell {
            session_id,
            command,
            model,
            agent,
            ..
        } => {
            let agent = agent.or_else(|| app.default_agent().map(str::to_string));
            shell_effects::run_session_shell(client, tx, session_id, command, model, agent)
        }
        Effect::RespondPermission {
            session_id,
            permission_id,
            decision,
            message,
        } => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                if let Err(error) = client
                    .decide_approval(&permission_id, decision, message.as_deref())
                    .await
                {
                    turn_refusal::report_approval_refusal(&tx, session_id, permission_id, &error)
                        .await;
                }
            });
        }
        Effect::AnswerQuestion {
            request_id,
            answers,
        } => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                let accepted = client.answer_question(&request_id, &answers).await.is_ok();
                let _ = tx
                    .send(AppEvent::QuestionDelivered {
                        request_id,
                        accepted,
                    })
                    .await;
            });
        }
        Effect::RejectQuestion { request_id } => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                let accepted = client.dismiss_question(&request_id).await.is_ok();
                let _ = tx
                    .send(AppEvent::QuestionDelivered {
                        request_id,
                        accepted,
                    })
                    .await;
            });
        }
        Effect::RunCommand {
            session_id,
            command,
            arguments,
            mentions,
        } => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                if let Err(error) = client
                    .run_command(&session_id, &command, &arguments, &mentions)
                    .await
                {
                    let failed = AppEvent::RunCommandFailed(session_id.clone(), command, arguments);
                    turn_refusal::report_failure(&tx, &session_id, failed, &error).await;
                }
            });
        }
        Effect::LoadMcpInventory => {
            runtime::refresh_mcp_inventory(client.clone(), tx.clone());
        }
        Effect::McpAuthorize { name } => {
            runtime::authorise_mcp_server(client.clone(), tx.clone(), name);
        }
        Effect::McpRevokeCredential { name } => {
            runtime::revoke_mcp_credential(client.clone(), tx.clone(), name);
        }
        Effect::MemoryForget { id } => {
            let client = client.clone();
            tokio::spawn(async move {
                let _ = client.memory_forget(&id).await;
            });
        }
        Effect::LoadList(kind) => {
            let client = client.clone();
            let tx = tx.clone();
            tokio::spawn(async move {
                let items = load_list(&client, kind).await;
                let _ = tx.send(AppEvent::ListLoaded(kind, items)).await;
            });
        }
        Effect::OpenShell => shell_effects::open_shell(client, tx),
        Effect::CloseShell { pty_id } => shell_effects::close_shell(client, tx, pty_id),
        Effect::CopyToClipboard { text } => local_effects::copy_to_clipboard(app, text),
        Effect::SetMouseCapture(enabled) => {
            runtime::set_mouse_capture(enabled);
        }
        Effect::ExportTranscript {
            path,
            markdown,
            open_after,
        } => local_effects::export_transcript(tx, path, markdown, open_after),
        Effect::SavePrefs { contents } => local_effects::save_prefs(contents),
        Effect::SaveHistory(contents) => local_effects::save_history(app, contents),
        Effect::SaveDrafts(contents) => local_effects::save_drafts(app, contents),
        Effect::ResolveAuth => auth_effects::resolve_auth(client, tx),
        Effect::StartEnterpriseLogin => auth_effects::start_enterprise_login(app, client, tx),
        Effect::CancelEnterpriseLogin => {
            if auth_effects::cancel_enterprise_login() {
                sign_in_audit::note(sign_in_audit::sign_in_failed(sign_in_audit::CANCELLED));
            }
        }
        Effect::RefreshTokens => auth_effects::refresh_tokens(app, client, tx),
        Effect::SubmitLocalSignIn(step) => {
            crate::local_sign_in_effects::submit(app, client, tx, step)
        }
        Effect::RefreshSession { session_id } => {
            crate::policy_effects::refresh_session(client, tx, session_id)
        }
        Effect::AcknowledgePolicyHold { session_id, retry } => {
            crate::policy_effects::acknowledge_policy_hold(client, tx, session_id, retry)
        }
        Effect::LoadBackgroundProcesses { session_id } => {
            crate::policy_effects::load_background_processes(client, tx, session_id)
        }
        Effect::StopBackgroundProcess {
            session_id,
            process_id,
        } => crate::policy_effects::stop_background_process(client, tx, session_id, process_id),
        Effect::Harness(effect) => crate::harness_effects::run(client, tx, effect),
    }
}
