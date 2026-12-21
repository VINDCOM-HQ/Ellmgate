use crate::capability::analysis::Analysis;
use crate::capability::analysis::located::{Reach, Spelled};
use crate::capability::words::Word;

const OUTPUT_FILES: [&str; 3] = ["-o", "--output", "/out:"];
const OUTPUT_FOLDERS: [&str; 6] = [
    "--outDir",
    "--out-dir",
    "--declarationDir",
    "-d",
    "--outFile",
    "/Fo",
];

fn value(args: &[Word], index: usize, flag: &str) -> Option<Word> {
    let word = &args[index];
    if word.text == flag {
        return args.get(index + 1).cloned();
    }
    let rest = word.text.strip_prefix(flag)?;
    let rest = rest.strip_prefix('=').unwrap_or(rest);
    let long = flag.starts_with("--") || flag.ends_with(':');
    (!rest.is_empty() && (long || flag.len() == 2)).then(|| Word {
        text: rest.to_string(),
        ..word.clone()
    })
}

fn located(args: &[Word], flags: &[&str], reach: Reach, analysis: &mut Analysis) -> bool {
    let mut any = false;
    for index in 0..args.len() {
        for flag in flags {
            if let Some(found) = value(args, index, flag) {
                analysis.locate_word(&found, reach.clone());
                any = true;
            }
        }
    }
    any
}

fn typescript(args: &[Word], analysis: &mut Analysis) {
    if args
        .iter()
        .any(|word| word.text.eq_ignore_ascii_case("--noemit") || word.text == "-noEmit")
    {
        return;
    }
    let project = (0..args.len())
        .find_map(|index| value(args, index, "-p").or_else(|| value(args, index, "--project")));
    let named = located(args, &OUTPUT_FOLDERS, Reach::Fill, analysis);
    if !named {
        let folder = project.map_or_else(|| Spelled::plain("."), |word| Spelled::of(&word));
        analysis.locate(folder, Reach::Fill);
    }
}

pub(in crate::capability) fn outputs(name: &str, args: &[Word], analysis: &mut Analysis) {
    let before = analysis.locations.located.len();
    if name == "tsc" {
        typescript(args, analysis);
    } else {
        native(args, analysis);
    }
    if analysis.locations.located.len() > before {
        analysis.writes_placed();
    }
}

fn native(args: &[Word], analysis: &mut Analysis) {
    let files = located(args, &OUTPUT_FILES, Reach::Write, analysis);
    let folders = located(args, &OUTPUT_FOLDERS, Reach::Fill, analysis);
    if !files && !folders {
        analysis.locate(Spelled::plain("."), Reach::Into);
    }
}
