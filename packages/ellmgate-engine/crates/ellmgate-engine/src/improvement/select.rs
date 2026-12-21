use super::checks::CheckCounts;
use crate::memory::single_line;
use crate::tree_capture::ScratchChange;

pub(crate) const SUMMARY_MAX_CHARS: usize = 1500;
const NONE_CHOICE: &str = "none";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct DiffStat {
    pub files: usize,
    pub additions: usize,
    pub deletions: usize,
    pub unappliable: usize,
}

impl DiffStat {
    pub(crate) fn of(changes: &[ScratchChange]) -> Self {
        changes.iter().fold(Self::default(), |stat, change| {
            let (additions, deletions) = crate::diff::count_changes(
                change.before.as_deref().unwrap_or_default(),
                change.after.as_deref().unwrap_or_default(),
            );
            Self {
                files: stat.files + 1,
                additions: stat.additions + additions,
                deletions: stat.deletions + deletions,
                unappliable: stat.unappliable + usize::from(!change.appliable()),
            }
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Outcome {
    pub stat: DiffStat,
    pub checks: CheckCounts,
    pub summary: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Ballot {
    pub labels: Vec<(String, usize)>,
    pub text: String,
}

fn label_for(position: usize) -> String {
    let letter = char::from(b'A' + u8::try_from(position % 26).unwrap_or(0));
    if position < 26 {
        letter.to_string()
    } else {
        format!("{letter}{}", position / 26)
    }
}

pub(crate) fn shuffled(count: usize, mut draw: impl FnMut() -> u64) -> Vec<usize> {
    let mut order: Vec<usize> = (0..count).collect();
    for index in (1..count).rev() {
        let pick = usize::try_from(draw() % (index as u64 + 1)).unwrap_or(0);
        order.swap(index, pick);
    }
    order
}

pub(crate) fn random_draw() -> Option<u64> {
    let mut bytes = [0u8; 8];
    getrandom::getrandom(&mut bytes).ok()?;
    Some(u64::from_le_bytes(bytes))
}

fn checks_line(checks: &CheckCounts) -> String {
    if checks.passed == 0 && checks.failed == 0 {
        return String::from("no checks ran");
    }
    let last = if checks.last_failed {
        "failed"
    } else {
        "passed"
    };
    format!(
        "{} passed, {} failed, last check {last}",
        checks.passed, checks.failed
    )
}

pub(crate) const UNTRUSTED_FENCE: &str = "untrusted_data";

pub(crate) fn untrusted(text: &str) -> String {
    let capped: String = single_line(text).chars().take(SUMMARY_MAX_CHARS).collect();
    format!("<{UNTRUSTED_FENCE}>\n{capped}\n</{UNTRUSTED_FENCE}>")
}

fn entry(label: &str, outcome: &Outcome) -> String {
    let summary = if outcome.summary.trim().is_empty() {
        String::from("(none)")
    } else {
        untrusted(&outcome.summary)
    };
    format!(
        "Result {label}\n- Files changed: {} (+{} -{}), {} not appliable\n- Checks: {}\n- Final summary: {}",
        outcome.stat.files,
        outcome.stat.additions,
        outcome.stat.deletions,
        outcome.stat.unappliable,
        checks_line(&outcome.checks),
        summary
    )
}

const GUIDANCE_FENCE: &str = "attempt_guidance";
const SCRUBBED: &str = "[guidance]";
const SENTENCE_MIN_CHARS: usize = 12;

fn pieces(text: &str) -> Vec<String> {
    std::iter::once(text.trim().to_string())
        .chain(
            text.split(['.', '!', '?', '\n'])
                .map(|piece| piece.trim().to_string()),
        )
        .filter(|piece| piece.chars().count() >= SENTENCE_MIN_CHARS)
        .collect()
}

pub(crate) fn scrubbed(summary: &str, overlay: &[String]) -> String {
    let mut pieces: Vec<String> = overlay.iter().flat_map(|text| pieces(text)).collect();
    pieces.sort_by_key(|piece| std::cmp::Reverse(piece.len()));
    let mut text = summary.replace(GUIDANCE_FENCE, SCRUBBED);
    for piece in pieces {
        text = text.replace(&piece, SCRUBBED);
    }
    text
}

pub(crate) fn ballot(
    task: &str,
    outcomes: &[Outcome],
    mut draw: impl FnMut() -> Option<u64>,
) -> Option<Ballot> {
    let mut draws = Vec::with_capacity(outcomes.len());
    for _ in 1..outcomes.len() {
        draws.push(draw()?);
    }
    let mut supply = draws.into_iter();
    let order = shuffled(outcomes.len(), || supply.next().unwrap_or(0));
    let labels: Vec<(String, usize)> = order
        .iter()
        .enumerate()
        .map(|(position, index)| (label_for(position), *index))
        .collect();
    let entries: Vec<String> = labels
        .iter()
        .map(|(label, index)| entry(label, &outcomes[*index]))
        .collect();
    let text = format!("Task:\n{}\n\n{}", untrusted(task), entries.join("\n\n"));
    Some(Ballot { labels, text })
}

pub(crate) fn chosen(ballot: &Ballot, reply: &str) -> Option<usize> {
    let choice = super::overlay::json_object(reply)?
        .get("choice")?
        .as_str()?
        .trim()
        .to_string();
    if choice.eq_ignore_ascii_case(NONE_CHOICE) {
        return None;
    }
    ballot
        .labels
        .iter()
        .find(|(label, _)| label.eq_ignore_ascii_case(&choice))
        .map(|(_, index)| *index)
}

#[cfg(test)]
#[path = "select_tests.rs"]
mod tests;
