use ellmgate_engine_api::client_audit::ClientAuditKind;
use ellmgate_local_storage::bwrap_probe::{self, Cause};
use tauri::{AppHandle, Wry};

use crate::webview_sandbox::{self, Bypass};

pub(crate) const WEBVIEW_SANDBOX_UNAVAILABLE: &str = "webview_sandbox_unavailable";
pub(crate) const SYSTEM_BWRAP: &str = "/usr/bin/bwrap";
#[cfg(target_os = "linux")]
const MAIN_WINDOW: &str = "main";
const REFUSAL_TITLE: &str = "Ellmgate cannot start";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Refusal {
    UserLayout(String),
    WebviewSandbox(Cause),
    WebviewSandboxBypassed(Bypass),
}

impl Refusal {
    pub(crate) fn message(&self) -> String {
        match self {
            Self::UserLayout(reason) => reason.clone(),
            Self::WebviewSandbox(cause) => format!(
                "Ellmgate cannot show its window on this computer: {}. The window's content runs in a sandbox that needs unprivileged user namespaces, and Ellmgate does not run it without that sandbox. Ask your administrator to allow user namespaces for Ellmgate users. ({}: {})",
                cause.host_setting(),
                bwrap_probe::UNAVAILABLE,
                cause.code()
            ),
            Self::WebviewSandboxBypassed(bypass) => format!(
                "Ellmgate cannot show its window on this computer: {}. The window's content runs in WebKit's bubblewrap sandbox, and Ellmgate does not run it without that sandbox. {} ({}: {})",
                bypass.host_setting(),
                bypass.advice(),
                bwrap_probe::UNAVAILABLE,
                bypass.code()
            ),
        }
    }

    pub(crate) fn audit_reason(&self) -> Option<String> {
        match self {
            Self::UserLayout(_) => None,
            Self::WebviewSandbox(cause) => Some(cause.audit_reason(WEBVIEW_SANDBOX_UNAVAILABLE)),
            Self::WebviewSandboxBypassed(bypass) => {
                Some(format!("{WEBVIEW_SANDBOX_UNAVAILABLE}_{}", bypass.code()))
            }
        }
    }

    pub(crate) fn stops_the_engine(&self) -> bool {
        matches!(self, Self::UserLayout(_))
    }

    pub(crate) fn blocks_the_webview(&self) -> bool {
        !self.stops_the_engine()
    }
}

pub(crate) fn user_layout_refusal() -> Option<Refusal> {
    ellmgate_local_storage::layout::require_user_layout()
        .err()
        .map(|error| Refusal::UserLayout(format!("{error:#}")))
}

pub(crate) fn webview_bwrap(exists: impl Fn(&str) -> bool) -> Option<&'static str> {
    Some(SYSTEM_BWRAP).filter(|candidate| exists(candidate))
}

pub(crate) fn webview_sandbox_refusal() -> Option<Refusal> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    let bwrap = webview_bwrap(|path| std::path::Path::new(path).is_file());
    if let Err(cause) = bwrap_probe::assess(bwrap.map(std::path::Path::new)) {
        return Some(Refusal::WebviewSandbox(cause));
    }
    bwrap
        .and_then(|path| webview_sandbox::bypass_on_this_host(std::path::Path::new(path)))
        .map(Refusal::WebviewSandboxBypassed)
}

pub(crate) fn present(app: &AppHandle<Wry>, refusal: &Refusal) {
    let message = refusal.message();
    tracing::error!("{message}");
    if let Some(reason) = refusal.audit_reason() {
        crate::engine_audit::record(ClientAuditKind::PolicyViolation, Some(&reason));
    }
    if show_in_window(app, &message) {
        return;
    }
    if refusal.blocks_the_webview() && show_in_own_window(app, &message) {
        return;
    }
    show_dialog(app, &message, refusal.stops_the_engine());
}

fn show_dialog(app: &AppHandle<Wry>, message: &str, exit_after: bool) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
    let handle = app.clone();
    app.dialog()
        .message(message)
        .title(REFUSAL_TITLE)
        .kind(MessageDialogKind::Error)
        .show(move |_| {
            if exit_after {
                handle.exit(1);
            }
        });
}

#[cfg(target_os = "linux")]
fn show_in_window(app: &AppHandle<Wry>, message: &str) -> bool {
    use gtk::prelude::{BoxExt, ContainerExt, WidgetExt};
    use tauri::Manager;

    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        return false;
    };
    let Ok(content) = window.default_vbox() else {
        return false;
    };
    content.foreach(|child| child.hide());
    let label = refusal_label(message);
    content.pack_start(&label, true, true, 0);
    label.show();
    let _ = window.show();
    true
}

#[cfg(target_os = "linux")]
fn refusal_label(message: &str) -> gtk::Label {
    use gtk::prelude::{LabelExt, WidgetExt};

    let label = gtk::Label::new(Some(message));
    label.set_line_wrap(true);
    label.set_max_width_chars(72);
    label.set_selectable(true);
    label.set_margin_top(48);
    label.set_margin_bottom(48);
    label.set_margin_start(48);
    label.set_margin_end(48);
    label
}

#[cfg(target_os = "linux")]
fn show_in_own_window(app: &AppHandle<Wry>, message: &str) -> bool {
    use gtk::prelude::{ContainerExt, GtkWindowExt, WidgetExt};

    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    window.set_title(REFUSAL_TITLE);
    window.set_position(gtk::WindowPosition::Center);
    window.add(&refusal_label(message));
    let handle = app.clone();
    window.connect_delete_event(move |_, _| {
        handle.exit(1);
        gtk::glib::Propagation::Proceed
    });
    window.show_all();
    true
}

#[cfg(not(target_os = "linux"))]
fn show_in_window(_app: &AppHandle<Wry>, _message: &str) -> bool {
    false
}

#[cfg(not(target_os = "linux"))]
fn show_in_own_window(_app: &AppHandle<Wry>, _message: &str) -> bool {
    false
}

#[cfg(test)]
#[path = "startup_refusal_tests.rs"]
mod tests;
