use std::collections::HashSet;

use ratatui::crossterm::event::{KeyCode, KeyModifiers};

use super::*;
use crate::state::AppState;

#[test]
fn slash_names_are_unique_lowercase_and_slash_free() {
    let mut seen = HashSet::new();
    for spec in COMMANDS {
        assert!(seen.insert(spec.slash), "duplicate /{}", spec.slash);
        assert_eq!(spec.slash, spec.slash.to_lowercase());
        assert!(!spec.slash.contains('/') && !spec.slash.contains(' '));
        assert!(!spec.title.is_empty());
    }
}

#[test]
fn command_ids_are_unique() {
    let mut seen = HashSet::new();
    for spec in COMMANDS {
        assert!(seen.insert(spec.id), "{:?} listed twice", spec.id);
    }
}

#[test]
fn keys_are_unique() {
    let mut seen: Vec<KeyChord> = Vec::new();
    for chord in COMMANDS.iter().filter_map(|spec| spec.key) {
        assert!(!seen.contains(&chord), "{} bound twice", chord.label());
        seen.push(chord);
    }
}

#[test]
fn no_key_shares_a_code_with_backspace_tab_enter_or_escape() {
    for chord in COMMANDS.iter().filter_map(|spec| spec.key) {
        if chord.modifiers.contains(KeyModifiers::CONTROL) {
            assert!(
                !matches!(chord.code, KeyCode::Char('h' | 'i' | 'm' | '[')),
                "{} collides with a control code",
                chord.label()
            );
        }
    }
}

#[test]
fn no_prefix_chord_or_retired_name_remains() {
    for spec in COMMANDS {
        assert_ne!(spec.key, Some(KeyChord::ctrl('x')));
        for retired in [
            "stash",
            "stash-pop",
            "unstash",
            "stashes",
            "stash-list",
            "keybinds",
            "leader",
            "summarize",
            "sessions",
            "models",
            "unrevert",
        ] {
            assert_ne!(spec.slash, retired);
        }
    }
}

#[test]
fn lookups_find_commands_by_slash_and_by_key() {
    assert_eq!(
        by_slash("draft").map(|spec| spec.id),
        Some(CommandId::Draft)
    );
    assert_eq!(
        by_slash("DRAFTS").map(|spec| spec.id),
        Some(CommandId::Drafts)
    );
    assert!(by_slash("stash").is_none());
    assert_eq!(
        by_key(KeyCode::Char('p'), KeyModifiers::CONTROL).map(|spec| spec.id),
        Some(CommandId::Commands)
    );
    assert_eq!(
        by_key(KeyCode::BackTab, KeyModifiers::SHIFT).map(|spec| spec.id),
        Some(CommandId::Mode)
    );
    assert!(by_key(KeyCode::Char('x'), KeyModifiers::CONTROL).is_none());
    assert!(by_key(KeyCode::Char('p'), KeyModifiers::NONE).is_none());
}

#[test]
fn every_group_has_commands_and_every_command_a_known_group() {
    for group in GROUPS {
        assert!(in_group(*group).next().is_some(), "{group:?} is empty");
    }
    for spec in COMMANDS {
        assert!(GROUPS.contains(&spec.group));
    }
}

#[test]
fn every_command_dispatches_against_a_default_state_without_panicking() {
    for spec in COMMANDS {
        let mut app = AppState::new();
        let _ = app.run_command(spec.id, "");
    }
}

#[test]
fn the_key_reference_lists_every_bound_command() {
    let reference = key_reference();
    for spec in COMMANDS {
        if let Some(chord) = spec.key {
            assert!(
                reference.iter().any(|(keys, _)| *keys == chord.label()),
                "{} missing",
                chord.label()
            );
        }
    }
    assert!(reference.iter().any(|(keys, _)| keys == "Esc"));
    assert!(reference.iter().any(|(keys, _)| keys.contains("Ctrl+J")));
}

#[test]
fn key_labels_read_like_the_docs() {
    assert_eq!(KeyChord::ctrl('p').label(), "Ctrl+P");
    assert_eq!(
        by_id(CommandId::Mode)
            .and_then(|spec| spec.key)
            .map(|chord| chord.label()),
        Some(String::from("Shift+Tab"))
    );
}
