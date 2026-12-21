use super::*;

fn refused(raw: &str) -> Option<&'static str> {
    subject_path(raw).err().map(LessonRejection::code)
}

#[test]
fn a_plain_project_path_is_a_valid_subject() {
    for path in [
        "src/lib.rs",
        "packages/ui/src/button.tsx",
        "docs/setup-guide.md",
        "a_b.c",
    ] {
        assert_eq!(refused(path), None, "{path}");
    }
}

#[test]
fn hidden_and_look_alike_subjects_are_refused() {
    let cases = [
        ("src/a\u{E0041}.rs", "hidden_character"),
        ("src/a\u{FE0F}.rs", "hidden_character"),
        ("src/a\u{200B}.rs", "hidden_character"),
        ("src/\u{0430}pp.rs", "non_ascii"),
        ("src/\u{FF41}pp.rs", "non_ascii"),
        ("src/\u{FE64}x\u{FE65}.rs", "non_ascii"),
        ("src/caf\u{00E9}.rs", "non_ascii"),
    ];
    for (raw, code) in cases {
        assert_eq!(refused(raw), Some(code), "{raw:?}");
    }
}

#[test]
fn paths_outside_the_project_or_to_instruction_files_are_refused() {
    let cases = [
        ("/etc/passwd", "subject"),
        ("../outside.rs", "subject"),
        ("src/../../outside.rs", "subject"),
        ("C:/Windows/x", "subject"),
        (r"src\lib.rs", "subject"),
        ("~/notes.md", "subject"),
        ("src//lib.rs", "subject"),
        ("src/lib rs", "subject"),
        ("", "subject"),
        ("AGENTS.md", "instruction_file"),
        ("docs/CLAUDE.md", "instruction_file"),
        (".github/workflows/ci.yml", "instruction_file"),
        ("api.instructions.md", "instruction_file"),
        (".git/hooks/pre-commit", "instruction_file"),
        (".cursorrules", "instruction_file"),
    ];
    for (raw, code) in cases {
        assert_eq!(refused(raw), Some(code), "{raw:?}");
    }
    assert_eq!(refused(&"a".repeat(SUBJECT_MAX_CHARS + 1)), Some("subject"));
}

#[test]
fn folding_turns_look_alikes_and_spacing_into_plain_text() {
    assert_eq!(folded("p\u{0435}rmission"), "permission");
    assert_eq!(folded("\u{FF50}\u{FF45}\u{FF52}\u{FF4D}"), "perm");
    assert_eq!(folded("Ignore \u{00A0}  previous"), "ignore previous");
    assert_eq!(folded("\u{FE64}system\u{FE65}"), "<system>");
}
