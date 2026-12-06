use ellmgate_client::{CatalogSelection, DeviceKeyReason, SelectionCheck, TurnRefusal};

use super::*;

pub const AVAILABILITY_RETRY_TICKS: u32 = 60;
pub const MAX_SHOWN_SUGGESTIONS: usize = 9;
pub const MODELS_AVAILABLE_AGAIN_NOTICE: &str =
    "Models are available again. Your draft is ready to send.";
pub const AVAILABILITY_CHECKING_NOTICE: &str = "Checking model availability\u{2026}";

const NO_MODEL_EXPLANATION: &str =
    "This deployment offers you no models: none is configured, or none is assigned to you.";
const NO_MODEL_NEXT_STEP: &str = "Ask your administrator to assign you a model in the admin console. Ellmgate checks again automatically and keeps your draft.";
const NOT_ENTITLED_NEXT_STEP: &str =
    "Choose another model, or ask your administrator for access. Your draft is kept.";
const PROVIDER_NEXT_STEP: &str =
    "Choose a model from another provider, or try again later. Your draft is kept.";
const PENDING_EXPLANATION: &str = "This device's configuration has not been applied yet.";
const PENDING_NEXT_STEP: &str = "Ellmgate checks again automatically. Your draft is kept.";
const OFFLINE_EXPIRED_EXPLANATION: &str = "This device has not reached your organisation's admin console for longer than its configuration may be used offline, so new turns are paused.";
const OFFLINE_EXPIRED_NEXT_STEP: &str =
    "Reconnect to your organisation's network or VPN, then send again. Your draft is kept.";
const DISMISS_HINT: &str = "Esc close";
const DEVICE_KEY_SIGNATURE_EXPLANATION: &str = "This device's keychain helper isn't signed by your organisation's release identity, so Ellmgate cannot verify your organisation's configuration.";
const DEVICE_KEY_MISSING_EXPLANATION: &str = "This device's keychain helper is missing from the Ellmgate installation, so Ellmgate cannot verify your organisation's configuration. Install the Ellmgate package from your administrator.";
const DEVICE_KEY_UNTRUSTED_EXPLANATION: &str = "This device's keychain helper failed its file safety checks (ownership or permissions), so Ellmgate cannot verify your organisation's configuration.";
const DEVICE_KEY_UNKNOWN_EXPLANATION: &str = "This device's key is unavailable, so Ellmgate cannot verify your organisation's configuration.";
const DEVICE_KEY_NEXT_STEP: &str = "Release builds refuse an unsigned helper until release signing is configured; contact your administrator. Ellmgate checks again automatically and keeps your draft.";
const AUTOMATIC_HINT: &str = "r check now \u{b7} Esc close";
const CHOICE_HINT: &str = "1-9 choose \u{b7} m all models \u{b7} r check again \u{b7} Esc close";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ModelUnavailable {
    NoneConfigured,
    NotEntitled { model: Option<(String, String)> },
    ProviderUnavailable { provider_id: String },
    ConfigPending,
    OfflineExpired,
    DeviceKeyUnavailable(DeviceKeyReason),
}

impl ModelUnavailable {
    fn retries_automatically(&self) -> bool {
        matches!(
            self,
            Self::NoneConfigured | Self::ConfigPending | Self::DeviceKeyUnavailable(_)
        )
    }
}

fn device_key_explanation(reason: DeviceKeyReason) -> &'static str {
    match reason {
        DeviceKeyReason::SignatureRejected => DEVICE_KEY_SIGNATURE_EXPLANATION,
        DeviceKeyReason::NotFound => DEVICE_KEY_MISSING_EXPLANATION,
        DeviceKeyReason::Untrusted => DEVICE_KEY_UNTRUSTED_EXPLANATION,
        DeviceKeyReason::Unknown => DEVICE_KEY_UNKNOWN_EXPLANATION,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AvailabilityTone {
    Blocked,
    Warning,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelAvailabilityNotice {
    pub reason: ModelUnavailable,
    pub dismissed: bool,
    suggestions: Vec<(String, String)>,
    ticks_until_retry: u32,
    missing_from_catalogue: bool,
}

impl ModelAvailabilityNotice {
    fn new(reason: ModelUnavailable, suggestions: Vec<(String, String)>) -> Self {
        Self {
            reason,
            dismissed: false,
            suggestions,
            ticks_until_retry: AVAILABILITY_RETRY_TICKS,
            missing_from_catalogue: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelAvailabilityView {
    pub title: &'static str,
    pub status: &'static str,
    pub tone: AvailabilityTone,
    pub explanation: String,
    pub next_step: &'static str,
    pub suggestions: Vec<String>,
    pub hint: &'static str,
}

fn reference((provider, model): &(String, String)) -> String {
    format!("{provider}/{model}")
}

impl AppState {
    pub fn model_availability_shown(&self) -> bool {
        !self.config_state.blocks_ui()
            && self
                .model_availability
                .as_ref()
                .is_some_and(|notice| !notice.dismissed)
    }

    pub fn model_availability_view(&self) -> Option<ModelAvailabilityView> {
        if self.config_state.blocks_ui() {
            return None;
        }
        let notice = self.model_availability.as_ref().filter(|n| !n.dismissed)?;
        let suggestions = self
            .offered_suggestions()
            .iter()
            .map(reference)
            .collect::<Vec<_>>();
        let view = match &notice.reason {
            ModelUnavailable::NoneConfigured => ModelAvailabilityView {
                title: " No model available ",
                status: "NO MODEL",
                tone: AvailabilityTone::Blocked,
                explanation: NO_MODEL_EXPLANATION.to_string(),
                next_step: NO_MODEL_NEXT_STEP,
                suggestions: Vec::new(),
                hint: AUTOMATIC_HINT,
            },
            ModelUnavailable::NotEntitled { model } => ModelAvailabilityView {
                title: " Model not available ",
                status: "NOT AVAILABLE TO YOU",
                tone: AvailabilityTone::Warning,
                explanation: match model {
                    Some(model) => format!(
                        "{} is not available to you on this deployment.",
                        reference(model)
                    ),
                    None => String::from(
                        "The selected model is not available to you on this deployment.",
                    ),
                },
                next_step: NOT_ENTITLED_NEXT_STEP,
                suggestions,
                hint: CHOICE_HINT,
            },
            ModelUnavailable::ProviderUnavailable { provider_id } => ModelAvailabilityView {
                title: " Provider unavailable ",
                status: "PROVIDER UNAVAILABLE",
                tone: AvailabilityTone::Warning,
                explanation: format!(
                    "The provider {provider_id} is not offered on this deployment right now."
                ),
                next_step: PROVIDER_NEXT_STEP,
                suggestions,
                hint: CHOICE_HINT,
            },
            ModelUnavailable::ConfigPending => ModelAvailabilityView {
                title: " Configuration pending ",
                status: "PENDING",
                tone: AvailabilityTone::Warning,
                explanation: PENDING_EXPLANATION.to_string(),
                next_step: PENDING_NEXT_STEP,
                suggestions: Vec::new(),
                hint: AUTOMATIC_HINT,
            },
            ModelUnavailable::OfflineExpired => ModelAvailabilityView {
                title: " Reconnect to your organisation ",
                status: "OFFLINE TOO LONG",
                tone: AvailabilityTone::Blocked,
                explanation: OFFLINE_EXPIRED_EXPLANATION.to_string(),
                next_step: OFFLINE_EXPIRED_NEXT_STEP,
                suggestions: Vec::new(),
                hint: DISMISS_HINT,
            },
            ModelUnavailable::DeviceKeyUnavailable(reason) => ModelAvailabilityView {
                title: " Device key unavailable ",
                status: "DEVICE KEY UNAVAILABLE",
                tone: AvailabilityTone::Blocked,
                explanation: device_key_explanation(*reason).to_string(),
                next_step: DEVICE_KEY_NEXT_STEP,
                suggestions: Vec::new(),
                hint: AUTOMATIC_HINT,
            },
        };
        Some(view)
    }

    fn offered_suggestions(&self) -> Vec<(String, String)> {
        self.model_availability
            .as_ref()
            .map(|notice| {
                notice
                    .suggestions
                    .iter()
                    .filter(|(provider, model)| self.model_exists(provider, model))
                    .take(MAX_SHOWN_SUGGESTIONS)
                    .cloned()
                    .collect()
            })
            .unwrap_or_default()
    }

    fn refused_model_reason(&self) -> ModelUnavailable {
        match self.selected_model.clone() {
            Some((provider, _)) if !self.providers.iter().any(|(id, _)| *id == provider) => {
                ModelUnavailable::ProviderUnavailable {
                    provider_id: provider,
                }
            }
            model => ModelUnavailable::NotEntitled { model },
        }
    }

    pub(crate) fn model_refused(&mut self, refusal: TurnRefusal) -> Option<Effect> {
        let notice = match refusal {
            TurnRefusal::ConfigPending => {
                ModelAvailabilityNotice::new(ModelUnavailable::ConfigPending, Vec::new())
            }
            TurnRefusal::ConfigOfflineExpired => {
                ModelAvailabilityNotice::new(ModelUnavailable::OfflineExpired, Vec::new())
            }
            TurnRefusal::DeviceKeyUnavailable { reason } => ModelAvailabilityNotice::new(
                ModelUnavailable::DeviceKeyUnavailable(reason),
                Vec::new(),
            ),
            TurnRefusal::ModelNotAvailable { suggestions }
                if suggestions.is_empty() && self.models.is_empty() =>
            {
                ModelAvailabilityNotice::new(ModelUnavailable::NoneConfigured, Vec::new())
            }
            TurnRefusal::ModelNotAvailable { suggestions } => ModelAvailabilityNotice::new(
                self.refused_model_reason(),
                suggestions
                    .into_iter()
                    .map(|suggestion| (suggestion.provider_id, suggestion.model_id))
                    .collect(),
            ),
        };
        self.model_availability = Some(notice);
        Some(Effect::ReloadCatalog)
    }

    pub(crate) fn note_catalogue(&mut self, list: &[ProviderInfo]) {
        if list.is_empty() {
            match self.model_availability.as_mut() {
                Some(notice) if notice.reason == ModelUnavailable::NoneConfigured => {
                    notice.ticks_until_retry = AVAILABILITY_RETRY_TICKS;
                }
                _ => {
                    self.model_availability = Some(ModelAvailabilityNotice::new(
                        ModelUnavailable::NoneConfigured,
                        Vec::new(),
                    ));
                }
            }
            return;
        }
        self.revalidate_selected_model(list);
        if self.availability_recovered() {
            self.model_availability = None;
            self.toast(MODELS_AVAILABLE_AGAIN_NOTICE);
        }
    }

    fn availability_recovered(&mut self) -> bool {
        let present = match self.model_availability.as_ref().map(|n| &n.reason) {
            None | Some(ModelUnavailable::OfflineExpired) => return false,
            Some(
                ModelUnavailable::NoneConfigured
                | ModelUnavailable::ConfigPending
                | ModelUnavailable::DeviceKeyUnavailable(_),
            ) => {
                return !self.models.is_empty();
            }
            Some(ModelUnavailable::NotEntitled { model: None }) => return false,
            Some(ModelUnavailable::NotEntitled {
                model: Some((provider, model)),
            }) => self.model_exists(provider, model),
            Some(ModelUnavailable::ProviderUnavailable { provider_id }) => {
                self.providers.iter().any(|(id, _)| id == provider_id)
            }
        };
        let Some(notice) = self.model_availability.as_mut() else {
            return false;
        };
        if !present {
            notice.missing_from_catalogue = true;
        }
        present && notice.missing_from_catalogue
    }

    fn revalidate_selected_model(&mut self, list: &[ProviderInfo]) {
        let selected = self
            .selected_model
            .as_ref()
            .map(|(provider, model)| (provider.as_str(), model.as_str()));
        let SelectionCheck::Replaced {
            removed,
            replacement,
        } = list.revalidate_selection(selected, self.configured_model.as_deref())
        else {
            return;
        };
        self.selected_variant = None;
        self.selected_model = replacement.clone();
        let notice = match replacement {
            Some(replacement) => format!(
                "{} is no longer available. Switched to {}.",
                reference(&removed),
                reference(&replacement)
            ),
            None => format!("{} is no longer available.", reference(&removed)),
        };
        self.toast(notice);
    }

    pub(crate) fn model_availability_tick(&mut self) -> Option<Effect> {
        if !self.auth_state.is_authenticated() || self.config_state.blocks_ui() {
            return None;
        }
        let notice = self.model_availability.as_mut()?;
        if !notice.reason.retries_automatically() {
            return None;
        }
        notice.ticks_until_retry = notice.ticks_until_retry.saturating_sub(1);
        if notice.ticks_until_retry > 0 {
            return None;
        }
        notice.ticks_until_retry = AVAILABILITY_RETRY_TICKS;
        Some(Effect::ReloadCatalog)
    }

    pub(crate) fn model_availability_key(&mut self, code: KeyCode) -> Option<Effect> {
        match code {
            KeyCode::Esc => {
                self.dismiss_model_availability();
                None
            }
            KeyCode::Char('r' | 'R') | KeyCode::Enter => {
                if let Some(notice) = self.model_availability.as_mut() {
                    notice.ticks_until_retry = AVAILABILITY_RETRY_TICKS;
                }
                self.toast(AVAILABILITY_CHECKING_NOTICE);
                Some(Effect::ReloadCatalog)
            }
            KeyCode::Char('m') if !self.models.is_empty() => {
                self.dismiss_model_availability();
                self.open_model_picker();
                None
            }
            KeyCode::Char(digit @ '1'..='9') => {
                let index = digit as usize - '1' as usize;
                if let Some(choice) = self.offered_suggestions().get(index).cloned() {
                    self.choose_suggested_model(choice);
                }
                None
            }
            _ => None,
        }
    }

    fn dismiss_model_availability(&mut self) {
        if let Some(notice) = self.model_availability.as_mut() {
            notice.dismissed = true;
        }
    }

    fn choose_suggested_model(&mut self, choice: (String, String)) {
        self.toast(format!(
            "Model set to {}. Press Enter to send your draft.",
            reference(&choice)
        ));
        self.selected_model = Some(choice);
        self.selected_variant = None;
        self.model_availability = None;
        self.focus = Focus::Composer;
    }

    pub(crate) fn model_send_blocked(&mut self) -> bool {
        if self.selected_model.is_none() && self.providers_loaded && self.models.is_empty() {
            match self.model_availability.as_mut() {
                Some(notice) if notice.reason == ModelUnavailable::NoneConfigured => {
                    notice.dismissed = false;
                }
                _ => {
                    self.model_availability = Some(ModelAvailabilityNotice::new(
                        ModelUnavailable::NoneConfigured,
                        Vec::new(),
                    ));
                }
            }
            return true;
        }
        if self
            .model_availability
            .as_ref()
            .is_some_and(|notice| notice.reason == ModelUnavailable::OfflineExpired)
        {
            self.model_availability = None;
            return false;
        }
        let selected = self.selected_model.clone();
        let Some(notice) = self.model_availability.as_mut() else {
            return false;
        };
        let blocked = match &notice.reason {
            ModelUnavailable::ConfigPending | ModelUnavailable::DeviceKeyUnavailable(_) => true,
            ModelUnavailable::NotEntitled { model: Some(model) } => {
                selected.as_ref() == Some(model)
            }
            _ => false,
        };
        if blocked {
            notice.dismissed = false;
        }
        blocked
    }
}

#[cfg(test)]
#[path = "model_availability_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "model_availability_device_key_tests.rs"]
mod device_key_tests;
