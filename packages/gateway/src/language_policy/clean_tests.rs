use std::sync::Arc;

use super::clean::{CleanupRules, ProseCleaner, clean_text, clean_with_policy};
use crate::admin::LanguagePolicyManaged;

fn policy(characters: &[&str]) -> LanguagePolicyManaged {
    LanguagePolicyManaged {
        forbidden_characters: characters.iter().map(|c| (*c).to_string()).collect(),
        enabled: true,
        ..LanguagePolicyManaged::default()
    }
}

fn common() -> LanguagePolicyManaged {
    policy(&[
        "\u{2014}", "\u{2013}", "\u{2026}", "\u{201C}", "\u{201D}", "\u{2018}", "\u{2019}",
        "\u{2605}",
    ])
}

fn rules() -> Arc<CleanupRules> {
    CleanupRules::from_policy(&common()).expect("cleanable policy")
}

fn clean(input: &str) -> String {
    clean_text(&rules(), input)
}

fn streamed(chunks: &[&str]) -> String {
    let mut cleaner = ProseCleaner::new(rules());
    let mut out = String::new();
    for chunk in chunks {
        out.push_str(&cleaner.push(chunk));
    }
    out.push_str(&cleaner.finish());
    out
}

#[test]
fn em_dashes_become_spaced_hyphens() {
    assert_eq!(clean("word\u{2014}word"), "word - word");
    assert_eq!(clean("word \u{2014} word"), "word - word");
    assert_eq!(clean("word  \u{2014}  word"), "word - word");
    assert_eq!(clean("\u{2014} lead"), "- lead");
    assert_eq!(clean("  \u{2014} indented"), "  - indented");
    assert_eq!(clean("tail \u{2014}\nnext"), "tail -\nnext");
    assert_eq!(clean("end\u{2014}"), "end -");
}

#[test]
fn mapped_characters_are_replaced_in_prose() {
    assert_eq!(clean("10\u{2013}20"), "10-20");
    assert_eq!(clean("wait\u{2026}"), "wait...");
    assert_eq!(
        clean("\u{201C}hi\u{201D} don\u{2019}t \u{2018}x\u{2019}"),
        "\"hi\" don't 'x'"
    );
}

#[test]
fn unmapped_characters_are_deleted_and_spaces_collapse() {
    assert_eq!(clean("Rated \u{2605}\u{2605} today"), "Rated today");
    assert_eq!(clean("a\u{2605}b"), "ab");
    assert_eq!(clean("\u{2605} item"), "item");
    assert_eq!(clean("done \u{2605}\nnext"), "done\nnext");
}

#[test]
fn only_listed_characters_change() {
    let only_dash = policy(&["\u{2014}"]);
    assert_eq!(
        clean_with_policy(&only_dash, "\u{201C}q\u{201D} a\u{2014}b \u{2026}"),
        "\u{201C}q\u{201D} a - b \u{2026}"
    );
}

#[test]
fn a_disabled_or_empty_policy_changes_nothing() {
    let disabled = LanguagePolicyManaged {
        enabled: false,
        ..common()
    };
    assert!(CleanupRules::from_policy(&disabled).is_none());
    assert!(CleanupRules::from_policy(&policy(&[])).is_none());
    assert!(CleanupRules::from_policy(&policy(&["--", " ", "`", "\n"])).is_none());
    let text = "a\u{2014}b \u{201C}c\u{201D}";
    assert_eq!(clean_with_policy(&disabled, text), text);
}

#[test]
fn fenced_code_is_never_touched() {
    let input = "Intro\u{2014}x\n```rust title=\"a\u{2014}b\"\nlet s = \"don\u{2019}t \u{2014} \u{2605}\";\n```\nafter\u{2014}y";
    let output = "Intro - x\n```rust title=\"a\u{2014}b\"\nlet s = \"don\u{2019}t \u{2014} \u{2605}\";\n```\nafter - y";
    assert_eq!(clean(input), output);
    assert_eq!(
        clean("~~~\n\u{2014}\n```\n~~~\nz\u{2014}w"),
        "~~~\n\u{2014}\n```\n~~~\nz - w"
    );
    assert_eq!(
        clean("````\n```\n\u{2014}\n```\n````\nok\u{2014}"),
        "````\n```\n\u{2014}\n```\n````\nok -"
    );
    assert_eq!(
        clean("   ```sh\n   echo \u{2014}\n   ```\nx\u{2014}y"),
        "   ```sh\n   echo \u{2014}\n   ```\nx - y"
    );
}

#[test]
fn a_fence_line_with_trailing_text_does_not_close_the_fence() {
    assert_eq!(
        clean("```\n``` not closed \u{2014}\n```\nout\u{2014}"),
        "```\n``` not closed \u{2014}\n```\nout -"
    );
}

#[test]
fn an_unterminated_fence_is_flushed_untouched_at_the_end() {
    assert_eq!(
        streamed(&[
            "Intro\u{2014}x\n```py\n",
            "print(\"\u{2014}\")\nstill \u{2014} "
        ]),
        "Intro - x\n```py\nprint(\"\u{2014}\")\nstill \u{2014} "
    );
}

#[test]
fn inline_code_spans_are_never_touched() {
    assert_eq!(
        clean("Use `a\u{2014}b` and `don\u{2019}t` now\u{2014}go"),
        "Use `a\u{2014}b` and `don\u{2019}t` now - go"
    );
    assert_eq!(
        clean("`` a ` b\u{2014}c `` then\u{2014}d"),
        "`` a ` b\u{2014}c `` then - d"
    );
    assert_eq!(clean("```a\u{2014}b```\u{2014}c"), "```a\u{2014}b``` - c");
    assert_eq!(
        clean("Run `cmd \u{2014} x\nNext\u{2014}line"),
        "Run `cmd \u{2014} x\nNext - line"
    );
}

#[test]
fn two_tildes_at_line_start_stay_prose() {
    assert_eq!(clean("~~a\u{2014}b~~"), "~~a - b~~");
}

#[test]
fn crlf_line_endings_count_as_line_end() {
    assert_eq!(clean("a \u{2014}\r\nb"), "a -\r\nb");
}

#[test]
fn every_two_way_split_of_a_mixed_sample_matches_the_whole() {
    let sample = "Intro\u{2014}text \u{201C}q\u{201D} \u{2605} x\n  \u{2014} item\n```js\nconst a = '\u{2014}'\n```\nDon\u{2019}t `x\u{2014}y` stop\u{2026}\n~~~\n\u{2014}\n~~~\nend \u{2014}";
    let whole = clean(sample);
    for (index, _) in sample.char_indices().skip(1) {
        let (head, tail) = sample.split_at(index);
        assert_eq!(streamed(&[head, tail]), whole, "split at byte {index}");
    }
    let points: Vec<String> = sample.chars().map(String::from).collect();
    let refs: Vec<&str> = points.iter().map(String::as_str).collect();
    assert_eq!(streamed(&refs), whole);
}

#[test]
fn every_three_way_split_of_a_short_sample_matches_the_whole() {
    let sample = "a \u{2014} `b\u{2014}`\n```\n\u{2014}\n```\nc\u{2019}d";
    let whole = clean(sample);
    let boundaries: Vec<usize> = sample.char_indices().map(|(i, _)| i).skip(1).collect();
    for (n, first) in boundaries.iter().enumerate() {
        for second in &boundaries[n..] {
            let parts = [
                &sample[..*first],
                &sample[*first..*second],
                &sample[*second..],
            ];
            assert_eq!(streamed(&parts), whole, "split at {first} and {second}");
        }
    }
}

#[test]
fn hold_back_is_limited_to_undecided_spacing_and_fence_candidates() {
    let mut cleaner = ProseCleaner::new(rules());
    assert_eq!(cleaner.push("Hello world "), "Hello world");
    assert_eq!(cleaner.push("\u{2014}"), "");
    assert_eq!(cleaner.push(" next"), " - next");
    assert_eq!(cleaner.push("\n`"), "\n");
    assert_eq!(cleaner.push("`"), "");
    assert_eq!(cleaner.push("`js\n"), "```js\n");
    assert_eq!(cleaner.push("x \u{2014} "), "x \u{2014} ");
    assert_eq!(cleaner.finish(), "");
}

#[test]
fn finish_releases_a_pending_spacing_run() {
    let mut cleaner = ProseCleaner::new(rules());
    assert_eq!(cleaner.push("the end"), "the end");
    assert_eq!(cleaner.push(" \u{2014}"), "");
    assert_eq!(cleaner.finish(), " -");
    let mut spaces = ProseCleaner::new(rules());
    assert_eq!(spaces.push("hard break  "), "hard break");
    assert_eq!(spaces.finish(), "  ");
}

#[test]
fn a_lone_line_start_candidate_is_released_as_prose_at_the_end() {
    let mut cleaner = ProseCleaner::new(rules());
    assert_eq!(cleaner.push("x\n``"), "x\n");
    assert_eq!(cleaner.finish(), "``");
}
