use super::*;

fn outcome(summary: &str, failed: bool) -> Outcome {
    Outcome {
        stat: DiffStat {
            files: 1,
            additions: 2,
            deletions: 1,
            unappliable: 0,
        },
        checks: CheckCounts {
            passed: u32::from(!failed),
            failed: u32::from(failed),
            last_failed: failed,
        },
        summary: summary.to_string(),
    }
}

fn counter(values: Vec<u64>) -> impl FnMut() -> u64 {
    let mut values = values.into_iter().cycle();
    move || values.next().unwrap_or(0)
}

fn drawn(values: Vec<u64>) -> impl FnMut() -> Option<u64> {
    let mut next = counter(values);
    move || Some(next())
}

#[test]
fn shuffling_is_a_permutation_that_depends_on_the_draw() {
    let first = shuffled(4, counter(vec![0]));
    let second = shuffled(4, counter(vec![3, 2, 1]));
    let mut sorted = first.clone();
    sorted.sort_unstable();
    assert_eq!(sorted, vec![0, 1, 2, 3]);
    assert_ne!(first, second);
}

#[test]
fn the_ballot_carries_only_labels_and_results() {
    let outcomes = vec![outcome("base done", false), outcome("candidate done", true)];
    let ballot =
        ballot("Fix the parser", &outcomes, drawn(vec![0])).unwrap_or_else(|| panic!("drawn"));
    assert_eq!(ballot.labels.len(), 2);
    assert!(ballot.text.contains("Result A"));
    assert!(ballot.text.contains("Result B"));
    for hidden in [
        "probe",
        "overlay",
        "candidate 1",
        "base attempt",
        "attempt_guidance",
        "index",
    ] {
        assert!(!ballot.text.to_lowercase().contains(hidden), "{hidden}");
    }
    assert!(ballot.text.contains("base done"));
}

#[test]
fn the_choice_maps_back_through_the_shuffled_labels() {
    let outcomes = vec![
        outcome("zero", false),
        outcome("one", false),
        outcome("two", false),
    ];
    let ballot = ballot("task", &outcomes, drawn(vec![2, 0])).unwrap_or_else(|| panic!("drawn"));
    for (label, index) in &ballot.labels {
        let reply = format!("{{\"choice\":\"{label}\"}}");
        assert_eq!(chosen(&ballot, &reply), Some(*index));
    }
    assert_eq!(chosen(&ballot, r#"{"choice":"none"}"#), None);
    assert_eq!(chosen(&ballot, r#"{"choice":"Z"}"#), None);
    assert_eq!(chosen(&ballot, "no json"), None);
}

#[test]
fn the_diff_stat_counts_files_lines_and_unappliable_changes() {
    let changes = vec![
        ScratchChange {
            path: String::from("a.txt"),
            before: Some(String::from("one\n")),
            after: Some(String::from("two\nthree\n")),
            binary: false,
            oversized: false,
            special: false,
            unsafe_path: false,
        },
        ScratchChange {
            path: String::from("b.bin"),
            before: None,
            after: None,
            binary: true,
            oversized: false,
            special: false,
            unsafe_path: false,
        },
    ];
    let stat = DiffStat::of(&changes);
    assert_eq!(stat.files, 2);
    assert_eq!(stat.unappliable, 1);
    assert_eq!((stat.additions, stat.deletions), (2, 1));
}

#[test]
fn without_randomness_there_is_no_ballot() {
    let outcomes = vec![outcome("zero", false), outcome("one", false)];
    assert_eq!(ballot("task", &outcomes, || None), None);
}

#[test]
fn a_summary_loses_the_text_of_its_own_guidance() {
    let overlay = vec![
        String::from("Write the result file first."),
        String::from("Keep the change small and focused."),
    ];
    let summary = "Done. As my guidance said: Write the result file first. I kept the change small and focused, see attempt_guidance.";
    let scrubbed = scrubbed(summary, &overlay);
    assert!(
        !scrubbed.contains("Write the result file first"),
        "{scrubbed}"
    );
    assert!(!scrubbed.contains("attempt_guidance"), "{scrubbed}");
    assert!(scrubbed.starts_with("Done."));
}
