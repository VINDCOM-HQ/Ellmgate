use crate::capability::analysis::Analysis;
use crate::capability::analysis::located::{MentionKind, Reach, Spelled};
use crate::capability::words::Word;

pub(super) fn drive_prefix(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() > 2
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'/' | b'\\')
}

const CWD_SPELLINGS: [&str; 7] = [
    "$(pwd)",
    "`pwd`",
    "${pwd}",
    "$pwd",
    "$(get-location)",
    "$(pwd -p)",
    "$pwd.path",
];

fn cwd_spelling(host: &str) -> Option<&'static str> {
    let lower = host.to_ascii_lowercase();
    CWD_SPELLINGS.iter().copied().find(|spelling| {
        lower == *spelling
            || lower.starts_with(&format!("{spelling}/"))
            || lower.starts_with(&format!("{spelling}\\"))
    })
}

pub(in crate::capability) fn names_cwd(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    let dotted = lower == "." || lower.starts_with("./") || lower.starts_with(".\\");
    dotted || cwd_spelling(host).is_some()
}

pub(super) fn cwd_relative(host: &str) -> String {
    cwd_spelling(host).map_or_else(
        || host.to_string(),
        |spelling| format!(".{}", &host[spelling.len()..]),
    )
}

pub(super) fn volume_host(value: &str) -> Option<(String, bool)> {
    let skip = if drive_prefix(value) {
        2
    } else if value.len() > 5 && value[..5].eq_ignore_ascii_case("$env:") {
        5
    } else {
        0
    };
    let split = value[skip..].find(':').map(|at| at + skip)?;
    let host = &value[..split];
    let options = &value[split + 1..];
    let readonly = options
        .split([':', ','])
        .any(|option| matches!(option, "ro" | "readonly"));
    Some((host.to_string(), readonly))
}

pub(super) fn mount_host(value: &str) -> Option<(String, bool)> {
    let parts: Vec<&str> = value.split(',').collect();
    let host = parts.iter().find_map(|part| {
        part.strip_prefix("source=")
            .or_else(|| part.strip_prefix("src="))
    })?;
    let readonly = parts.iter().any(|part| {
        matches!(
            *part,
            "readonly" | "ro" | "readonly=true" | "ro=true" | "readonly=1"
        )
    });
    Some((host.to_string(), readonly))
}

pub(super) fn host_path(host: &str) -> bool {
    host.starts_with(['/', '~', '$', '.', '%', '`', '\\']) || drive_prefix(host)
}

pub(super) fn mount_values(args: &[Word]) -> Vec<(String, bool, bool)> {
    let mut found = Vec::new();
    for (index, word) in args.iter().enumerate() {
        let text = word.text.as_str();
        let next = || args.get(index + 1).map(|next| next.text.clone());
        let (value, mount) = match text {
            "-v" | "--volume" => (next(), false),
            "--mount" => (next(), true),
            _ if text.starts_with("--volume=") => {
                (Some(text["--volume=".len()..].to_string()), false)
            }
            _ if text.starts_with("--mount=") => (Some(text["--mount=".len()..].to_string()), true),
            _ if text.starts_with("-v") && text.len() > 2 => (Some(text[2..].to_string()), false),
            _ => (None, false),
        };
        if let Some(value) = value {
            found.push((value, mount, word.dynamic));
        }
    }
    found
}

pub(super) fn container_runs(args: &[Word]) -> bool {
    let texts: Vec<String> = args.iter().map(|word| word.text.clone()).collect();
    let walk = crate::capability::credentials::options::walk(
        &texts,
        &crate::capability::credentials::options::DOCKER,
        2,
    );
    let words: Vec<&str> = walk.positionals.iter().map(String::as_str).collect();
    matches!(
        words.as_slice(),
        ["run" | "create", ..] | ["container" | "compose", "run" | "create", ..]
    )
}

pub(super) fn container_mounts(args: &[Word], analysis: &mut Analysis) {
    if !container_runs(args) {
        return;
    }
    for (value, mount, _) in mount_values(args) {
        let parsed = if mount {
            mount_host(&value)
        } else {
            volume_host(&value)
        };
        let Some((host, readonly)) = parsed.filter(|(host, _)| host_path(host)) else {
            continue;
        };
        let host = cwd_relative(&host);
        let spelled = Spelled {
            dynamic: host.contains(['$', '%', '`']),
            text: host,
            quoted: false,
            glob: false,
        };
        if readonly {
            analysis.mention_as(spelled, false, MentionKind::Broad);
        } else {
            analysis.writes_placed();
            analysis.locate(spelled, Reach::Fill);
        }
    }
}
