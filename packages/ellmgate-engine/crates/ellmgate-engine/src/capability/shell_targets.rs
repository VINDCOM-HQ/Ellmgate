use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use super::Capability;
use super::analysis::{Analysis, TARGETED_CAPABILITIES, is_known_target, is_known_url};
use super::precedence::CapabilityTargets;
use crate::shell_parser::Intent;

fn has_drive(path: &str) -> bool {
    let mut characters = path.chars();
    matches!(
        (characters.next(), characters.next()),
        (Some(letter), Some(':')) if letter.is_ascii_alphabetic()
    )
}

pub(crate) fn absolute_path(cwd: &str, path: &str) -> Option<String> {
    if path.starts_with('~') {
        return None;
    }
    let slashed = path.replace('\\', "/");
    let rooted =
        slashed.starts_with('/') || has_drive(&slashed) || Path::new(&slashed).is_absolute();
    let joined = if rooted {
        PathBuf::from(&slashed)
    } else {
        Path::new(cwd).join(&slashed)
    };
    let text = super::ledger::lexical(&joined)
        .to_string_lossy()
        .replace('\\', "/");
    (!text.is_empty()).then_some(text)
}

pub(crate) fn canonical_url(url: &str) -> Option<String> {
    ellmgate_engine_config::url_rule::canonical_url(url)
}

fn target_of(intent: &Intent, capability: Capability, cwd: &str) -> Option<Option<String>> {
    let text = match (intent, capability) {
        (Intent::Write { path }, Capability::FileWrite)
        | (Intent::Delete { path, .. }, Capability::FileDelete) => path.as_str(),
        (Intent::Network { url, .. }, Capability::NetworkOutbound) => url.as_deref().unwrap_or(""),
        _ => return None,
    };
    Some(match capability {
        Capability::NetworkOutbound if is_known_url(text) => canonical_url(text),
        Capability::FileWrite | Capability::FileDelete if is_known_target(text) => {
            absolute_path(cwd, text)
        }
        _ => None,
    })
}

fn targets_for(analysis: &Analysis, capability: Capability, cwd: &str) -> Option<Vec<String>> {
    if !analysis.capabilities.contains(&capability) || analysis.target_unknown(capability) {
        return None;
    }
    let found: Option<Vec<String>> = analysis
        .intents
        .iter()
        .filter_map(|intent| target_of(intent, capability, cwd))
        .collect();
    let unique: Vec<String> = found?
        .into_iter()
        .collect::<BTreeSet<String>>()
        .into_iter()
        .collect();
    (!unique.is_empty()).then_some(unique)
}

pub(crate) fn of_analysis(analysis: &Analysis, cwd: &str) -> CapabilityTargets {
    TARGETED_CAPABILITIES
        .into_iter()
        .filter_map(|capability| {
            targets_for(analysis, capability, cwd).map(|targets| (capability, targets))
        })
        .collect()
}

pub(crate) fn uniform(
    capabilities: &super::CapabilitySet,
    targets: &[String],
) -> CapabilityTargets {
    capabilities
        .iter()
        .map(|capability| (*capability, targets.to_vec()))
        .collect()
}

#[cfg(test)]
#[path = "shell_targets_tests.rs"]
mod tests;
