use super::action::ActionOutcome;

pub(crate) fn run(text: &str) -> (ActionOutcome, String) {
    (ActionOutcome::Reminded, text.to_string())
}

pub(crate) fn line(event: &str, text: &str) -> String {
    format!("Harness reminder after `{event}` (from your administrator's harness): {text}")
}
