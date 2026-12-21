use ellmgate_local_storage::SecureStore;

use super::client::notify_unenroll;
use super::console::AdminConsole;
use super::enrolled_console::forget_user_console;
use super::local_state::{DeviceKey, forget_user_scope, load_device_key};
use super::reroot::RerootEffects;

pub(crate) struct Previous {
    console: AdminConsole,
    device: Option<DeviceKey>,
}

#[cfg(test)]
impl Previous {
    pub(crate) fn console(&self) -> &AdminConsole {
        &self.console
    }
}

pub(crate) struct Replaced {
    pub(crate) console: AdminConsole,
    pub(crate) device: Option<DeviceKey>,
    pub(crate) other_console: bool,
    pub(crate) complete: bool,
}

fn previous_console(current: &AdminConsole, pointer: Option<&str>) -> AdminConsole {
    pointer
        .and_then(|url| AdminConsole::parse(url).ok())
        .filter(|console| console.url() != current.url())
        .unwrap_or_else(|| current.clone())
}

pub(crate) fn previous_user_enrolment(
    store: &SecureStore,
    current: &AdminConsole,
    pointer: Option<&str>,
) -> Option<Previous> {
    let console = previous_console(current, pointer);
    let device = load_device_key(store, &console).ok().flatten();
    let other_console = console.url() != current.url();
    (device.is_some() || other_console).then_some(Previous { console, device })
}

fn step(name: &'static str, outcome: anyhow::Result<()>) -> bool {
    if outcome.is_err() {
        tracing::warn!(
            event = "enrollment",
            outcome = "replacement_incomplete",
            step = name,
            "part of the previous enrolment's local state could not be removed; the new enrolment's bindings still refuse it"
        );
    }
    outcome.is_ok()
}

pub(crate) fn clear_previous(
    store: &SecureStore,
    previous: Previous,
    current: &AdminConsole,
    new_enrollment_id: &str,
    effects: &dyn RerootEffects,
) -> Option<Replaced> {
    let same_enrolment = previous.console.url() == current.url()
        && previous
            .device
            .as_ref()
            .is_some_and(|device| device.enrollment_id == new_enrollment_id);
    if same_enrolment {
        return None;
    }
    let other_console = previous.console.url() != current.url();
    let mut complete = true;
    if other_console {
        complete &= step(
            "previous_console_scope",
            forget_user_scope(store, &previous.console),
        );
        complete &= step(
            "previous_console_pointer",
            forget_user_console(previous.console.url()),
        );
        complete &= step(
            "previous_console_sessions",
            crate::session_timeout::forget_console(store, &previous.console),
        );
    }
    complete &= step(
        "sessions",
        crate::session_timeout::forget_console(store, current),
    );
    complete &= step("cached_config", effects.remove_cached_config());
    effects.drop_bearer();
    effects.clear_config_etag();
    complete &= step(
        "device_credential",
        effects.forget_device_credential(&previous.console),
    );
    complete &= step("identity_cache", effects.clear_identity_cache());
    Some(Replaced {
        console: previous.console,
        device: previous.device,
        other_console,
        complete,
    })
}

pub(crate) async fn notify_replaced(http: &reqwest::Client, replaced: &Replaced) -> bool {
    let Some(device) = replaced.device.as_ref() else {
        return false;
    };
    notify_unenroll(
        http,
        replaced.console.url(),
        &device.key,
        &device.enrollment_id,
    )
    .await
    .is_ok()
}

pub(crate) fn log_replaced(scope: &'static str, replaced: &Replaced, console_notified: bool) {
    tracing::info!(
        event = "enrollment",
        outcome = "replaced_previous_enrollment",
        scope,
        other_console = replaced.other_console,
        local_state_cleared = replaced.complete,
        console_notified,
        "the previous enrolment was replaced; its local state was removed and its admin console was told"
    );
}

#[cfg(test)]
#[path = "replace_tests.rs"]
mod tests;
