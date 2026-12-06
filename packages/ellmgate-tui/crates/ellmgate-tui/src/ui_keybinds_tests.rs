use std::path::PathBuf;

use ellmgate_app_core::commands::{self, GROUPS};
use ratatui::{Terminal, backend::TestBackend};

use crate::dialog::Overlay;
use crate::state::AppState;

fn overlay_screen(overlay: Overlay, width: u16, height: u16) -> String {
    let mut app = AppState::new();
    app.overlay = Some(overlay);
    let mut terminal = Terminal::new(TestBackend::new(width, height)).expect("terminal");
    terminal
        .draw(|frame| crate::ui::draw(frame, &mut app))
        .expect("draw");
    let buffer = terminal.backend().buffer().clone();
    (0..buffer.area.height)
        .map(|row| {
            (0..buffer.area.width)
                .map(|column| buffer[(column, row)].symbol())
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[test]
fn the_keys_panel_shows_the_composer_keys_and_still_fits() {
    let screen = overlay_screen(Overlay::Keys, 120, 50);
    for expected in [
        "Alt+U / Ctrl+_",
        "Alt+R / Ctrl+Y",
        "Shift+Enter / Ctrl+J",
        "Ctrl+P",
        "Ctrl+R",
        "Shift+Tab",
        "Esc to close",
    ] {
        assert!(screen.contains(expected), "{expected}\n{screen}");
    }
    assert!(!screen.contains("Ctrl+X"), "{screen}");
    assert!(!screen.contains("leader"), "{screen}");
}

#[test]
fn the_keys_and_help_panels_render_every_registry_group() {
    for overlay in [Overlay::Keys, Overlay::Help] {
        let screen = overlay_screen(overlay, 160, 60);
        for group in GROUPS {
            assert!(
                screen.contains(group.title()),
                "{}\n{screen}",
                group.title()
            );
        }
        assert!(screen.contains("/draft"), "{screen}");
        assert!(!screen.contains("stash"), "{screen}");
    }
}

fn repo_file(relative: &str) -> String {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../..")
        .join(relative);
    std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
}

fn between(text: &str, name: &str) -> String {
    let starts = [
        format!("<!-- {name}:start -->"),
        format!("{{/* {name}:start */}}"),
    ];
    let ends = [
        format!("<!-- {name}:end -->"),
        format!("{{/* {name}:end */}}"),
    ];
    let start = starts
        .iter()
        .find_map(|marker| text.find(marker.as_str()).map(|at| at + marker.len()))
        .unwrap_or_else(|| panic!("{name} start marker missing"));
    let end = ends
        .iter()
        .find_map(|marker| text[start..].find(marker.as_str()).map(|at| start + at))
        .unwrap_or_else(|| panic!("{name} end marker missing"));
    text[start..end].to_string()
}

fn normalise(markdown: &str) -> Vec<Vec<String>> {
    markdown
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(|line| {
            if !line.starts_with('|') {
                return vec![line.to_string()];
            }
            let marked = line.replace("\\|", "\u{1}");
            marked
                .trim_matches('|')
                .split('|')
                .map(|cell| cell.trim().replace('\u{1}', "|").replace("\\_", "_"))
                .collect()
        })
        .filter(|cells| {
            !cells
                .iter()
                .all(|cell| !cell.is_empty() && cell.chars().all(|c| matches!(c, '-' | ':')))
        })
        .collect()
}

const KEY_DOCS: [&str; 1] = ["packages/webdocs/src/content/docs/tui/keybindings.mdx"];

const COMMAND_DOCS: [&str; 1] =
    ["packages/webdocs/src/content/docs/tui/slash-commands-and-skills.mdx"];

#[test]
fn the_documented_key_table_equals_the_registry() {
    let expected = normalise(&commands::markdown_key_table());
    for doc in KEY_DOCS {
        let found = normalise(&between(&repo_file(doc), "keys"));
        assert_eq!(
            found,
            expected,
            "{doc} is out of date; expected:\n{}",
            commands::markdown_key_table()
        );
    }
}

#[test]
fn the_documented_command_table_equals_the_registry() {
    let expected = normalise(&commands::markdown_command_table());
    for doc in COMMAND_DOCS {
        let found = normalise(&between(&repo_file(doc), "commands"));
        assert_eq!(
            found,
            expected,
            "{doc} is out of date; expected:\n{}",
            commands::markdown_command_table()
        );
    }
}
