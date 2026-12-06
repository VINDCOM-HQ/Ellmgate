use std::sync::OnceLock;

use serde::Serialize;

use crate::hygiene;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Critical,
    High,
    Medium,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Finding {
    #[serde(rename = "type")]
    pub kind: String,
    pub pattern: String,
    pub severity: Severity,
    pub line: usize,
    pub redacted: String,
}

pub trait SecretRedactor: Send + Sync {
    fn redact(&self, text: &str) -> String;
    fn contains_secret(&self, text: &str) -> bool;
    fn detect(&self, text: &str) -> Vec<Finding>;
}

static INSTALLED: OnceLock<&'static dyn SecretRedactor> = OnceLock::new();

pub fn install_redactor(redactor: &'static dyn SecretRedactor) -> bool {
    INSTALLED.set(redactor).is_ok()
}

pub fn full_redactor_installed() -> bool {
    INSTALLED.get().is_some()
}

fn installed() -> Option<&'static dyn SecretRedactor> {
    INSTALLED.get().copied()
}

pub fn redact_text(text: &str) -> String {
    let floor = hygiene::redact(text);
    match installed() {
        Some(redactor) => redactor.redact(&floor),
        None => floor,
    }
}

pub fn contains_secret(text: &str) -> bool {
    hygiene::contains_credential(text)
        || installed().is_some_and(|redactor| redactor.contains_secret(text))
}

pub fn detect(text: &str) -> Vec<Finding> {
    let floor = hygiene::detect(text);
    match installed() {
        Some(redactor) => {
            let beyond_floor = redactor.detect(&hygiene::redact(text));
            floor.into_iter().chain(beyond_floor).collect()
        }
        None => floor,
    }
}
