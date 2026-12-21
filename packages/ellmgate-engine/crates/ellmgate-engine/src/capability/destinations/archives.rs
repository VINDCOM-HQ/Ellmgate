use super::flags::{options, with_text};
use crate::capability::analysis::Analysis;
use crate::capability::analysis::located::{Reach, Spelled};
use crate::capability::words::Word;

pub(super) fn unzip_shape(args: &[Word], analysis: &mut Analysis) -> (bool, Option<Word>) {
    if args
        .iter()
        .any(|word| word.text.starts_with('-') && word.text.contains(':'))
    {
        analysis.outside_grammar();
        analysis.target_unresolved();
    }
    let found = options(args, "dxP", &[]);
    (
        found.has(&['l', 'v', 'Z'], &[]),
        found.value(&['d'], &[]).cloned(),
    )
}

pub(super) fn extraction(name: &str, args: &[Word], analysis: &mut Analysis) {
    let (listing, destination) = match name {
        "unzip" => unzip_shape(args, analysis),
        "7z" | "7za" => {
            let listing = args
                .first()
                .is_some_and(|word| matches!(word.text.as_str(), "l" | "t" | "h"));
            let out = args.iter().find_map(|word| {
                word.text
                    .strip_prefix("-o")
                    .map(|rest| with_text(word, rest))
            });
            (listing, out)
        }
        _ => {
            let shape = tar_shape(args);
            if shape.absolute {
                analysis.outside_grammar();
                analysis.target_unresolved();
            }
            if shape.creating {
                if let Some(archive) = shape.archive.filter(|word| word.text != "-") {
                    analysis.locate_word(&archive, Reach::Write);
                }
                return;
            }
            (shape.listing, shape.destination)
        }
    };
    if listing {
        return;
    }
    analysis.record_extraction();
    match destination {
        Some(directory) => analysis.locate_word(&directory, Reach::Fill),
        None => analysis.locate(Spelled::plain("."), Reach::Into),
    }
}

pub(super) struct TarShape {
    absolute: bool,
    listing: bool,
    creating: bool,
    destination: Option<Word>,
    archive: Option<Word>,
}

pub(super) fn tar_shape(args: &[Word]) -> TarShape {
    let mut expanded = args.to_vec();
    if let Some(first) = expanded.first_mut()
        && !first.text.starts_with('-')
        && !first.text.is_empty()
        && first.text.chars().all(|c| c.is_ascii_alphabetic())
    {
        first.text = format!("-{}", first.text);
    }
    let found = options(&expanded, "fCbHKLNTVgX", &["file", "directory"]);
    TarShape {
        absolute: found.has(&['P'], &["absolute-names"]),
        listing: found.has(&['t'], &["list", "diff", "compare"]),
        creating: found.has(&['c', 'r', 'u'], &["create", "append", "update"]),
        destination: found.value(&['C'], &["directory"]).cloned(),
        archive: found.value(&['f'], &["file"]).cloned(),
    }
}
