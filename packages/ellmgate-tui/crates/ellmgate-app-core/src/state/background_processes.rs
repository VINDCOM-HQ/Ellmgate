use ellmgate_engine_api::session::BackgroundProcess;

use super::*;
use crate::untrusted_text::plain_text;

pub const NO_BACKGROUND_PROCESSES: &str = "No background processes are running for this session.";
pub const BACKGROUND_PROCESS_ALREADY_ENDED: &str = "That process had already ended.";
const LIST_FAILED: &str = "Could not list the background processes. Try again.";
const STOP_FAILED: &str = "Could not stop the process. Try again.";
const STOPPED: &str = "Process stopped.";
const OPEN_A_SESSION: &str = "Open a session to see its background processes.";
const DESCRIPTION_LIMIT: usize = 120;
const UNNAMED_PROCESS: &str = "background process";

fn description_of(process: &BackgroundProcess) -> String {
    plain_text(&process.description, DESCRIPTION_LIMIT)
        .unwrap_or_else(|| String::from(UNNAMED_PROCESS))
}

fn item_for(process: &BackgroundProcess) -> PickerItem {
    PickerItem {
        id: process.id.clone(),
        label: description_of(process),
        detail: format!("pid {}", process.pid),
        selectable: true,
    }
}

impl AppState {
    pub(crate) fn open_background_processes(&mut self) -> Option<Effect> {
        let Some(session_id) = self.current_session_id() else {
            self.toast(OPEN_A_SESSION);
            return None;
        };
        Some(Effect::LoadBackgroundProcesses { session_id })
    }

    fn show_background_processes(
        &mut self,
        session_id: &str,
        processes: &[BackgroundProcess],
    ) -> Option<Effect> {
        if self.current_session_id().as_deref() != Some(session_id) {
            return None;
        }
        if !matches!(
            self.overlay,
            None | Some(Overlay::List {
                kind: ListKind::BackgroundProcesses,
                ..
            })
        ) {
            return None;
        }
        if processes.is_empty() {
            self.overlay = None;
            self.toast(NO_BACKGROUND_PROCESSES);
            return None;
        }
        let title = format!("background processes ({}) · Enter stops", processes.len());
        self.overlay = Some(Overlay::List {
            kind: ListKind::BackgroundProcesses,
            picker: PickerState::new(title, processes.iter().map(item_for).collect()),
        });
        None
    }

    pub(crate) fn confirm_stop_background_process(
        &mut self,
        process_id: String,
        label: Option<String>,
    ) -> Option<Effect> {
        let session_id = self.current_session_id()?;
        let label = label.unwrap_or_else(|| String::from(UNNAMED_PROCESS));
        self.overlay = Some(Overlay::Confirm(ConfirmState {
            title: String::from("stop background process"),
            body: format!(
                "Stop \"{label}\"? It and everything it started end now. Only you can stop it."
            ),
            selected_yes: false,
            action: ConfirmAction::StopBackgroundProcess {
                session_id,
                process_id,
            },
        }));
        None
    }

    pub(super) fn apply_background_process_event(&mut self, event: AppEvent) -> Option<Effect> {
        match event {
            AppEvent::BackgroundProcesses {
                session_id,
                processes,
            } => self.show_background_processes(&session_id, &processes),
            AppEvent::BackgroundProcessesFailed(session_id) => {
                if self.current_session_id().as_deref() == Some(session_id.as_str()) {
                    self.toast(LIST_FAILED);
                }
                None
            }
            AppEvent::BackgroundProcessStopped { session_id } => {
                self.toast(STOPPED);
                Some(Effect::LoadBackgroundProcesses { session_id })
            }
            AppEvent::BackgroundProcessStopFailed { session_id, gone } => {
                if gone {
                    self.toast(BACKGROUND_PROCESS_ALREADY_ENDED);
                    return Some(Effect::LoadBackgroundProcesses { session_id });
                }
                self.toast(STOP_FAILED);
                None
            }
            _ => None,
        }
    }
}

#[cfg(test)]
#[path = "background_processes_tests.rs"]
mod tests;
