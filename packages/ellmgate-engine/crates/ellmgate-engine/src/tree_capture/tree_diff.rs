use std::collections::HashMap;

use serde_json::{Value, json};

use super::store::ShadowStore;

const BINARY_SNIFF_BYTES: usize = 8192;
const SUBMODULE_MODE: &str = "160000";
const LINK_MODE: &str = "120000";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Change {
    Added,
    Deleted,
    Modified,
}

impl Change {
    fn label(self) -> &'static str {
        match self {
            Self::Added => "added",
            Self::Deleted => "deleted",
            Self::Modified => "modified",
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Entry {
    pub(super) path: String,
    pub(super) change: Change,
    pub(super) before: Option<String>,
    pub(super) after: Option<String>,
    pub(super) special: bool,
}

fn blob_side(mode: &str, object: &str) -> Option<String> {
    let absent = object.bytes().all(|byte| byte == b'0');
    (!absent && mode != SUBMODULE_MODE).then(|| object.to_string())
}

pub(super) fn parse_raw(raw: &[u8]) -> Vec<Entry> {
    let text = String::from_utf8_lossy(raw);
    let mut fields = text.split('\0');
    let mut entries = Vec::new();
    while let Some(meta) = fields.next() {
        let Some(path) = fields.next() else {
            break;
        };
        let columns: Vec<&str> = meta.trim_start_matches(':').split(' ').collect();
        let [old_mode, new_mode, old_object, new_object, status] = columns.as_slice() else {
            continue;
        };
        if path.is_empty() {
            continue;
        }
        let change = match status.chars().next() {
            Some('A') => Change::Added,
            Some('D') => Change::Deleted,
            _ => Change::Modified,
        };
        entries.push(Entry {
            path: path.to_string(),
            change,
            before: blob_side(old_mode, old_object),
            after: blob_side(new_mode, new_object),
            special: [old_mode, new_mode]
                .iter()
                .any(|mode| **mode == LINK_MODE || **mode == SUBMODULE_MODE),
        });
    }
    entries
}

pub(super) fn parse_names(raw: &[u8]) -> Vec<String> {
    String::from_utf8_lossy(raw)
        .split('\0')
        .filter(|name| !name.is_empty())
        .map(str::to_string)
        .collect()
}

fn header_end(bytes: &[u8], from: usize) -> Option<usize> {
    bytes[from..]
        .iter()
        .position(|byte| *byte == b'\n')
        .map(|offset| from + offset)
}

pub(super) fn parse_batch(raw: &[u8]) -> HashMap<String, Vec<u8>> {
    let mut blobs = HashMap::new();
    let mut cursor = 0;
    while let Some(end) = header_end(raw, cursor) {
        let header = String::from_utf8_lossy(&raw[cursor..end]).to_string();
        cursor = end + 1;
        let columns: Vec<&str> = header.split(' ').collect();
        let [object, _kind, size] = columns.as_slice() else {
            continue;
        };
        let Ok(size) = size.parse::<usize>() else {
            continue;
        };
        let Some(body) = raw.get(cursor..cursor + size) else {
            break;
        };
        blobs.insert(object.to_string(), body.to_vec());
        cursor += size + 1;
    }
    blobs
}

pub(super) fn looks_binary(bytes: &[u8]) -> bool {
    bytes[..bytes.len().min(BINARY_SNIFF_BYTES)].contains(&0)
}

fn read_blobs(store: &ShadowStore, entries: &[Entry]) -> HashMap<String, Vec<u8>> {
    let wanted: Vec<&str> = entries
        .iter()
        .flat_map(|entry| [entry.before.as_deref(), entry.after.as_deref()])
        .flatten()
        .collect();
    if wanted.is_empty() {
        return HashMap::new();
    }
    let request = wanted.iter().fold(String::new(), |mut request, object| {
        request.push_str(object);
        request.push('\n');
        request
    });
    store
        .run_fed(&["cat-file", "--batch"], request.as_bytes())
        .map(|raw| parse_batch(&raw))
        .unwrap_or_default()
}

fn side_content<'a>(
    blobs: &'a HashMap<String, Vec<u8>>,
    side: Option<&String>,
) -> Option<&'a [u8]> {
    match side {
        None => Some(&[]),
        Some(object) => blobs.get(object).map(Vec::as_slice),
    }
}

fn describe(entry: &Entry, blobs: &HashMap<String, Vec<u8>>) -> Value {
    let (before, after) = side_content(blobs, entry.before.as_ref())
        .zip(side_content(blobs, entry.after.as_ref()))
        .filter(|(before, after)| !looks_binary(before) && !looks_binary(after))
        .map(|(before, after)| {
            (
                String::from_utf8_lossy(before).into_owned(),
                String::from_utf8_lossy(after).into_owned(),
            )
        })
        .unwrap_or_default();
    let (additions, deletions) = crate::diff::count_changes(&before, &after);
    json!({
        "file": entry.path,
        "before": before,
        "after": after,
        "additions": additions,
        "deletions": deletions,
        "status": entry.change.label(),
    })
}

pub(super) fn between(store: &ShadowStore, from: &str, to: &str, pathspec: &str) -> Vec<Value> {
    let Ok(raw) = store.run(&[
        "diff-tree",
        "-r",
        "-z",
        "--raw",
        "--no-renames",
        from,
        to,
        "--",
        pathspec,
    ]) else {
        return Vec::new();
    };
    let entries = parse_raw(&raw);
    let blobs = read_blobs(store, &entries);
    entries
        .iter()
        .map(|entry| describe(entry, &blobs))
        .collect()
}
