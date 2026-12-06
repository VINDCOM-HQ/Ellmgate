use serde::Deserialize;

use super::clean::{CleanupRules, ProseCleaner, clean_with_policy};
use super::render::system_prompt_block;
use crate::admin::LanguagePolicyManaged;

const FIXTURES: &str =
    include_str!("../../../platform-core/src/schemas/language-policy-fixtures.json");

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixtures {
    prompt_blocks: Vec<PromptCase>,
    cleanup: Vec<CleanupCase>,
    #[serde(default)]
    chunked: Vec<ChunkedCase>,
}

#[derive(Deserialize)]
struct PromptCase {
    name: String,
    policy: LanguagePolicyManaged,
    block: String,
}

#[derive(Deserialize)]
struct CleanupCase {
    name: String,
    policy: LanguagePolicyManaged,
    input: String,
    output: String,
    #[serde(default)]
    chunks: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct ChunkedCase {
    name: String,
    policy: LanguagePolicyManaged,
    chunks: Vec<String>,
    output: String,
}

fn fixtures() -> Fixtures {
    serde_json::from_str(FIXTURES).expect("language policy fixtures parse")
}

fn stream_through(policy: &LanguagePolicyManaged, chunks: &[&str]) -> String {
    let Some(rules) = CleanupRules::from_policy(policy) else {
        return chunks.concat();
    };
    let mut cleaner = ProseCleaner::new(rules);
    let mut out = String::new();
    for chunk in chunks {
        out.push_str(&cleaner.push(chunk));
    }
    out.push_str(&cleaner.finish());
    out
}

#[test]
fn every_prompt_block_fixture_renders_byte_for_byte() {
    let fixtures = fixtures();
    assert!(!fixtures.prompt_blocks.is_empty());
    for case in &fixtures.prompt_blocks {
        assert_eq!(
            system_prompt_block(&case.policy),
            case.block,
            "prompt block fixture {}",
            case.name
        );
    }
}

#[test]
fn every_cleanup_fixture_matches_in_one_piece() {
    let fixtures = fixtures();
    assert!(!fixtures.cleanup.is_empty());
    for case in &fixtures.cleanup {
        assert_eq!(
            clean_with_policy(&case.policy, &case.input),
            case.output,
            "cleanup fixture {}",
            case.name
        );
    }
}

#[test]
fn every_cleanup_fixture_matches_one_code_point_at_a_time() {
    for case in &fixtures().cleanup {
        let points: Vec<String> = case.input.chars().map(String::from).collect();
        let chunks: Vec<&str> = points.iter().map(String::as_str).collect();
        assert_eq!(
            stream_through(&case.policy, &chunks),
            case.output,
            "per code point cleanup fixture {}",
            case.name
        );
    }
}

#[test]
fn every_cleanup_fixture_matches_when_split_at_every_boundary() {
    for case in &fixtures().cleanup {
        for (index, _) in case.input.char_indices().skip(1) {
            let (head, tail) = case.input.split_at(index);
            assert_eq!(
                stream_through(&case.policy, &[head, tail]),
                case.output,
                "cleanup fixture {} split at byte {index}",
                case.name
            );
        }
    }
}

#[test]
fn every_chunked_fixture_matches_its_stated_chunks() {
    let fixtures = fixtures();
    let inline_chunked = fixtures
        .cleanup
        .iter()
        .filter_map(|case| {
            case.chunks
                .as_ref()
                .map(|chunks| (&case.name, &case.policy, chunks, &case.output))
        })
        .collect::<Vec<_>>();
    let separate = fixtures
        .chunked
        .iter()
        .map(|case| (&case.name, &case.policy, &case.chunks, &case.output));
    let all = inline_chunked
        .into_iter()
        .chain(separate)
        .collect::<Vec<_>>();
    assert!(!all.is_empty(), "fixtures carry chunked cases");
    for (name, policy, chunks, output) in all {
        let refs: Vec<&str> = chunks.iter().map(String::as_str).collect();
        assert_eq!(
            &stream_through(policy, &refs),
            output,
            "chunked fixture {name}"
        );
    }
}
