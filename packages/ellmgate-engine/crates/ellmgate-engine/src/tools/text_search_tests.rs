use super::*;

struct Fixture {
    root: std::path::PathBuf,
}

impl Fixture {
    fn new(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "ellmgate-ripgrep-search-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::create_dir_all(root.join(".config")).unwrap();
        std::fs::create_dir_all(root.join(".git")).unwrap();
        std::fs::write(root.join("README.md"), "alpha needle\nbeta\n").unwrap();
        std::fs::write(
            root.join("src").join("main.rs"),
            "fn main() {}\nlet needle = 1; needle();\r\nNEEDLE upper\n",
        )
        .unwrap();
        std::fs::write(root.join(".config").join("hidden.toml"), "needle = true").unwrap();
        std::fs::write(root.join(".git").join("HEAD"), "needle ref").unwrap();
        std::fs::write(root.join(".gitignore"), "ignored.txt\n").unwrap();
        std::fs::write(root.join("ignored.txt"), "needle hidden by gitignore").unwrap();
        std::fs::write(root.join("blob.bin"), b"needle\0binary").unwrap();
        Self { root }
    }

    fn request<'a>(&'a self, pattern: &'a str, globs: &'a [String]) -> SearchRequest<'a> {
        SearchRequest {
            root: &self.root,
            pattern,
            globs,
            exclude_git: true,
            max_per_file: None,
            max_matches: None,
            deadline: None,
            relative_paths: true,
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn summary(outcome: &SearchOutcome) -> Vec<(String, usize, String)> {
    let mut rows: Vec<(String, usize, String)> = outcome
        .matches
        .iter()
        .map(|found| {
            (
                found.path.replace('\\', "/"),
                found.line_number,
                found.line.clone(),
            )
        })
        .collect();
    rows.sort();
    rows
}

#[test]
fn finds_matching_lines_in_hidden_files_but_honours_gitignore_and_skips_binaries() {
    let fixture = Fixture::new("basic");
    let outcome = search(&fixture.request("needle", &[])).unwrap();
    assert_eq!(
        summary(&outcome),
        vec![
            (
                String::from(".config/hidden.toml"),
                1,
                String::from("needle = true")
            ),
            (String::from("README.md"), 1, String::from("alpha needle")),
            (
                String::from("src/main.rs"),
                2,
                String::from("let needle = 1; needle();\r")
            ),
        ]
    );
    assert!(!outcome.had_errors);
}

#[test]
fn matching_is_case_sensitive_by_default_like_ripgrep() {
    let fixture = Fixture::new("case");
    let outcome = search(&fixture.request("NEEDLE", &[])).unwrap();
    assert_eq!(
        summary(&outcome),
        vec![(String::from("src/main.rs"), 3, String::from("NEEDLE upper"))]
    );
    let insensitive = search(&fixture.request("(?i)needle upper", &[])).unwrap();
    assert_eq!(summary(&insensitive).len(), 1);
}

#[test]
fn include_and_exclude_globs_filter_the_searched_files() {
    let fixture = Fixture::new("globs");
    let include = [String::from("*.rs")];
    assert_eq!(
        summary(&search(&fixture.request("needle", &include)).unwrap())
            .into_iter()
            .map(|row| row.0)
            .collect::<Vec<_>>(),
        vec![String::from("src/main.rs")]
    );
    let exclude = [String::from("!src/**")];
    let paths: Vec<String> = summary(&search(&fixture.request("needle", &exclude)).unwrap())
        .into_iter()
        .map(|row| row.0)
        .collect();
    assert_eq!(
        paths,
        vec![
            String::from(".config/hidden.toml"),
            String::from("README.md")
        ]
    );
}

#[test]
fn the_git_directory_is_searched_only_when_not_excluded() {
    let fixture = Fixture::new("git-dir");
    let mut request = fixture.request("needle ref", &[]);
    assert!(search(&request).unwrap().matches.is_empty());
    request.exclude_git = false;
    assert_eq!(search(&request).unwrap().matches.len(), 1);
}

#[test]
fn submatches_and_offsets_use_byte_positions_like_ripgrep_json() {
    let fixture = Fixture::new("offsets");
    let outcome = search(&fixture.request("needle", &[String::from("*.rs")])).unwrap();
    let found = &outcome.matches[0];
    assert_eq!(found.absolute_offset, "fn main() {}\n".len());
    assert_eq!(
        found.submatches,
        vec![
            Submatch {
                text: String::from("needle"),
                start: 4,
                end: 10
            },
            Submatch {
                text: String::from("needle"),
                start: 16,
                end: 22
            },
        ]
    );
    assert!(found.line_with_terminator.ends_with('\n'));
}

#[test]
fn max_per_file_caps_matches_within_each_file() {
    let fixture = Fixture::new("max-count");
    std::fs::write(fixture.root.join("many.txt"), "needle\nneedle\nneedle\n").unwrap();
    let globs = [String::from("many.txt")];
    let mut request = fixture.request("needle", &globs);
    request.max_per_file = Some(2);
    assert_eq!(search(&request).unwrap().matches.len(), 2);
}

#[test]
fn absolute_paths_are_reported_when_relative_paths_are_not_requested() {
    let fixture = Fixture::new("absolute");
    let globs = [String::from("README.md")];
    let mut request = fixture.request("needle", &globs);
    request.relative_paths = false;
    let outcome = search(&request).unwrap();
    assert_eq!(
        outcome.matches[0].path,
        fixture.root.join("README.md").to_string_lossy()
    );
}

#[test]
fn a_single_file_root_is_searched_directly() {
    let fixture = Fixture::new("single-file");
    let file = fixture.root.join("README.md");
    let outcome = search(&SearchRequest {
        root: &file,
        pattern: "beta",
        globs: &[],
        exclude_git: false,
        max_per_file: None,
        max_matches: None,
        deadline: None,
        relative_paths: false,
    })
    .unwrap();
    assert_eq!(outcome.matches.len(), 1);
    assert_eq!(outcome.matches[0].line_number, 2);
}

#[test]
fn an_invalid_pattern_or_glob_yields_no_search() {
    let fixture = Fixture::new("invalid");
    assert!(search(&fixture.request("(unclosed", &[])).is_none());
    assert!(search(&fixture.request("needle", &[String::from("src/[")])).is_none());
}

#[test]
fn a_missing_root_reports_an_error_instead_of_matches() {
    let missing = std::env::temp_dir().join("ellmgate-ripgrep-search-missing-root");
    let outcome = search(&SearchRequest {
        root: &missing,
        pattern: "x",
        globs: &[],
        exclude_git: false,
        max_per_file: None,
        max_matches: None,
        deadline: None,
        relative_paths: false,
    })
    .unwrap();
    assert!(outcome.matches.is_empty());
    assert!(outcome.had_errors);
}

#[test]
fn json_rendering_matches_the_ripgrep_match_data_shape() {
    let found = LineMatch {
        path: String::from("src/main.rs"),
        line_number: 2,
        line: String::from("let needle = 1;"),
        line_with_terminator: String::from("let needle = 1;\n"),
        absolute_offset: 13,
        submatches: vec![Submatch {
            text: String::from("needle"),
            start: 4,
            end: 10,
        }],
    };
    assert_eq!(
        found.to_ripgrep_json(),
        serde_json::json!({
            "path": { "text": "src/main.rs" },
            "lines": { "text": "let needle = 1;\n" },
            "line_number": 2,
            "absolute_offset": 13,
            "submatches": [{ "match": { "text": "needle" }, "start": 4, "end": 10 }]
        })
    );
}

#[test]
fn files_over_the_size_cap_are_skipped() {
    let fixture = Fixture::new("size-cap");
    let file = std::fs::File::create(fixture.root.join("huge.txt")).unwrap();
    file.set_len(MAX_FILE_BYTES + 1).unwrap();
    let globs = [String::from("huge.txt")];
    let outcome = search(&fixture.request("[\\x00a]", &globs)).unwrap();
    assert!(outcome.matches.is_empty());
}

#[test]
fn utf16_files_with_a_byte_order_mark_are_searched_as_text() {
    let fixture = Fixture::new("utf16");
    let mut bytes = vec![0xFF, 0xFE];
    for unit in "first\nthe needle\n".encode_utf16() {
        bytes.extend(unit.to_le_bytes());
    }
    std::fs::write(fixture.root.join("wide.txt"), bytes).unwrap();
    let globs = [String::from("wide.txt")];
    let outcome = search(&fixture.request("needle", &globs)).unwrap();
    assert_eq!(
        summary(&outcome),
        vec![(String::from("wide.txt"), 2, String::from("the needle"))]
    );
}

#[test]
fn a_nul_after_the_sniffed_prefix_ends_the_search_of_that_file() {
    let fixture = Fixture::new("late-nul");
    let mut bytes = b"needle early\n".to_vec();
    bytes.extend(std::iter::repeat_n(b'x', 9 * 1024));
    bytes.extend(b"\n\0needle late\n");
    std::fs::write(fixture.root.join("late.txt"), bytes).unwrap();
    let globs = [String::from("late.txt")];
    let outcome = search(&fixture.request("needle", &globs)).unwrap();
    assert_eq!(outcome.matches.len(), 1);
    assert_eq!(outcome.matches[0].line, "needle early");
}

#[test]
fn the_overall_match_budget_stops_the_walk_and_reports_truncation() {
    let fixture = Fixture::new("budget");
    std::fs::write(fixture.root.join("many.txt"), "needle\n".repeat(50)).unwrap();
    std::fs::write(fixture.root.join("more.txt"), "needle\n".repeat(50)).unwrap();
    let globs = [String::from("*.txt")];
    let mut request = fixture.request("needle", &globs);
    request.max_matches = Some(5);
    let outcome = search(&request).unwrap();
    assert_eq!(outcome.matches.len(), 5);
    assert!(outcome.truncated);
}

#[test]
fn an_expired_deadline_stops_the_walk_and_reports_truncation() {
    let fixture = Fixture::new("deadline");
    let mut request = fixture.request("needle", &[]);
    request.deadline = Some(Duration::ZERO);
    let outcome = search(&request).unwrap();
    assert!(outcome.matches.is_empty());
    assert!(outcome.truncated);
}

#[test]
fn submatches_per_line_are_capped() {
    let fixture = Fixture::new("submatch-cap");
    std::fs::write(fixture.root.join("dense.txt"), "a".repeat(1000)).unwrap();
    let globs = [String::from("dense.txt")];
    let outcome = search(&fixture.request("a", &globs)).unwrap();
    assert_eq!(outcome.matches[0].submatches.len(), MAX_SUBMATCHES_PER_LINE);
}
