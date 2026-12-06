use std::path::Path;

use base64::Engine;
use serde_json::{Value, json};

use crate::project;

fn git_text(args: &[&str], cwd: &str) -> String {
    crate::tools::trusted_program::git_command()
        .and_then(|mut program| program.args(args).current_dir(cwd).output())
        .ok()
        .map(|output| String::from_utf8_lossy(&output.stdout).to_string())
        .unwrap_or_default()
}

pub(crate) fn status(directory: &str) -> Vec<Value> {
    if !project::is_git(directory) {
        return Vec::new();
    }
    let mut changed: Vec<Value> = Vec::new();

    let numstat = git_text(
        &["-c", "core.quotepath=false", "diff", "--numstat", "HEAD"],
        directory,
    );
    for line in numstat.trim().split('\n').filter(|line| !line.is_empty()) {
        let mut parts = line.splitn(3, '\t');
        let added = parts.next().unwrap_or("");
        let removed = parts.next().unwrap_or("");
        let Some(filepath) = parts.next() else {
            continue;
        };
        changed.push(json!({
            "path": filepath,
            "added": if added == "-" { 0 } else { added.parse::<i64>().unwrap_or(0) },
            "removed": if removed == "-" { 0 } else { removed.parse::<i64>().unwrap_or(0) },
            "status": "modified",
        }));
    }

    let untracked = git_text(
        &[
            "-c",
            "core.quotepath=false",
            "ls-files",
            "--others",
            "--exclude-standard",
        ],
        directory,
    );
    for filepath in untracked.trim().split('\n').filter(|line| !line.is_empty()) {
        let Ok(bytes) = std::fs::read(Path::new(directory).join(filepath)) else {
            continue;
        };
        let lines = bytes.iter().filter(|&&byte| byte == b'\n').count() as i64 + 1;
        changed.push(json!({
            "path": filepath,
            "added": lines,
            "removed": 0,
            "status": "added",
        }));
    }

    let deleted = git_text(
        &[
            "-c",
            "core.quotepath=false",
            "diff",
            "--name-only",
            "--diff-filter=D",
            "HEAD",
        ],
        directory,
    );
    for filepath in deleted.trim().split('\n').filter(|line| !line.is_empty()) {
        changed.push(json!({
            "path": filepath,
            "added": 0,
            "removed": 0,
            "status": "deleted",
        }));
    }

    changed
}

const ARCHIVES: &[&str] = &[
    "7z", "bz2", "cab", "gz", "lz", "lz4", "lzma", "rar", "tar", "tgz", "txz", "xz", "z", "zip",
    "zst",
];
const AUDIO: &[&str] = &[
    "aac", "aif", "aiff", "flac", "m4a", "mid", "midi", "mp3", "oga", "ogg", "opus", "wav", "weba",
    "wma",
];
const VIDEO: &[&str] = &[
    "avi", "flv", "m4v", "mkv", "mov", "mp4", "mpeg", "mpg", "ogv", "webm", "wmv",
];
const DOCUMENTS: &[&str] = &[
    "doc", "docx", "epub", "key", "numbers", "odp", "ods", "odt", "pages", "pdf", "ppt", "pptx",
    "xls", "xlsx",
];
const FONTS: &[&str] = &["eot", "otf", "ttc", "ttf", "woff", "woff2"];
const DATA_STORES: &[&str] = &[
    "accdb",
    "ckpt",
    "db",
    "h5",
    "mdb",
    "npy",
    "npz",
    "onnx",
    "parquet",
    "pkl",
    "pt",
    "safetensors",
    "sqlite",
    "sqlite3",
];
const COMPILED: &[&str] = &[
    "a", "bin", "class", "com", "dex", "dll", "dylib", "efi", "exe", "jar", "ko", "lib", "node",
    "o", "oat", "obj", "odex", "pdb", "pyc", "pyd", "pyo", "rlib", "so", "sys", "vdex", "wasm",
];
const INSTALLERS: &[&str] = &[
    "aab", "apk", "appimage", "deb", "dmg", "ear", "flatpak", "img", "ipa", "iso", "msi", "msix",
    "pkg", "rpm", "snap", "vhd", "vhdx", "vmdk", "war", "xapk",
];

const BINARY_FAMILIES: &[&[&str]] = &[
    ARCHIVES,
    AUDIO,
    VIDEO,
    DOCUMENTS,
    FONTS,
    DATA_STORES,
    COMPILED,
    INSTALLERS,
];

fn has_binary_extension(ext: &str) -> bool {
    BINARY_FAMILIES
        .iter()
        .any(|family| family.binary_search(&ext).is_ok())
}

const IMAGE_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "bmp", "webp", "ico", "tif", "tiff", "svg", "svgz", "avif",
    "apng", "jxl", "heic", "heif", "raw", "cr2", "nef", "arw", "dng", "orf", "raf", "pef", "x3f",
];

const INFINITY_CONTEXT: usize = 1 << 30;

fn extension(file: &str) -> String {
    Path::new(file)
        .extension()
        .map(|ext| ext.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

fn image_mime_type(file: &str) -> String {
    match extension(file).as_str() {
        "png" => "image/png".to_string(),
        "jpg" | "jpeg" => "image/jpeg".to_string(),
        "gif" => "image/gif".to_string(),
        "bmp" => "image/bmp".to_string(),
        "webp" => "image/webp".to_string(),
        "ico" => "image/x-icon".to_string(),
        "tif" | "tiff" => "image/tiff".to_string(),
        "svg" | "svgz" => "image/svg+xml".to_string(),
        "avif" => "image/avif".to_string(),
        "apng" => "image/apng".to_string(),
        "jxl" => "image/jxl".to_string(),
        "heic" => "image/heic".to_string(),
        "heif" => "image/heif".to_string(),
        other => format!("image/{other}"),
    }
}

fn is_content_binary(bytes: &[u8]) -> bool {
    let window = &bytes[..bytes.len().min(4096)];
    if window.contains(&0) {
        return true;
    }
    if window.is_empty() {
        return false;
    }
    let non_printable = window
        .iter()
        .filter(|byte| **byte < 9 || (**byte > 13 && **byte < 32) || **byte == 127)
        .count();
    non_printable as f64 / window.len() as f64 > 0.3
}

pub(crate) fn read(directory: &str, file: &str) -> Result<Value, ()> {
    let worktree = project::worktree(directory);
    let full = Path::new(directory).join(file);
    let full_str = full.to_string_lossy().to_string();
    if !contains(directory, &full_str) && !contains(&worktree, &full_str) {
        return Err(());
    }
    let ext = extension(file);

    if IMAGE_EXTENSIONS.contains(&ext.as_str()) {
        if let Ok(bytes) = std::fs::read(&full) {
            let content = base64::engine::general_purpose::STANDARD.encode(bytes);
            return Ok(json!({
                "type": "text",
                "content": content,
                "mimeType": image_mime_type(file),
                "encoding": "base64",
            }));
        }
        return Ok(json!({ "type": "text", "content": "" }));
    }

    if has_binary_extension(&ext) {
        return Ok(json!({ "type": "binary", "content": "" }));
    }

    let Ok(bytes) = std::fs::read(&full) else {
        return Ok(json!({ "type": "text", "content": "" }));
    };
    if is_content_binary(&bytes) {
        return Ok(json!({ "type": "binary", "content": "" }));
    }

    let content = String::from_utf8_lossy(&bytes).trim().to_string();

    if project::is_git(directory) {
        let mut diff = git_text(&["diff", file], directory);
        if diff.trim().is_empty() {
            diff = git_text(&["diff", "--staged", file], directory);
        }
        if !diff.trim().is_empty() {
            let original = git_text(&["show", &format!("HEAD:{file}")], directory);
            let patch = crate::diff::structured_patch(&crate::diff::PatchRequest {
                old_header: Some("old"),
                new_header: Some("new"),
                context: INFINITY_CONTEXT,
                ignore_whitespace: true,
                ..crate::diff::PatchRequest::for_file(file, &original, &content)
            });
            let diff_str = crate::diff::format_patch(&patch);
            return Ok(json!({
                "type": "text",
                "content": content,
                "patch": patch,
                "diff": diff_str,
            }));
        }
    }

    Ok(json!({ "type": "text", "content": content }))
}

const FIND_TEXT_MAX_PER_FILE: usize = 10;

const FIND_TEXT_MAX_MATCHES: usize = 1_000;

pub(crate) fn find_text(directory: &str, pattern: &str) -> Option<Vec<Value>> {
    crate::tools::text_search::search(&crate::tools::text_search::SearchRequest {
        root: std::path::Path::new(directory),
        pattern,
        globs: &[],
        exclude_git: true,
        max_per_file: Some(FIND_TEXT_MAX_PER_FILE),
        max_matches: Some(FIND_TEXT_MAX_MATCHES),
        deadline: Some(crate::tools::text_search::DEFAULT_DEADLINE),
        relative_paths: true,
    })
    .map(|outcome| {
        outcome
            .matches
            .iter()
            .map(crate::tools::text_search::LineMatch::to_ripgrep_json)
            .collect()
    })
}

pub(crate) fn search_root(directory: &str, session_id: Option<&str>) -> String {
    match session_id.filter(|session_id| !session_id.is_empty()) {
        Some(session_id) => {
            let worktree = crate::project::worktree(directory);
            crate::prompt::resolve_session_cwd(directory, &worktree, session_id)
        }
        None => directory.to_string(),
    }
}

fn fuzzy_score(query: &str, target: &str) -> Option<i64> {
    let query_lower = query.to_lowercase();
    let target_lower = target.to_lowercase();
    let query_chars: Vec<char> = query_lower.chars().collect();
    let target_chars: Vec<char> = target_lower.chars().collect();
    let mut score: i64 = 0;
    let mut query_index = 0;
    let mut last_match: Option<usize> = None;
    for (index, character) in target_chars.iter().enumerate() {
        if query_index >= query_chars.len() {
            break;
        }
        if *character == query_chars[query_index] {
            score += 10;
            if let Some(previous) = last_match
                && index == previous + 1
            {
                score += 15;
            }
            if index == 0
                || matches!(
                    target_chars.get(index - 1),
                    Some('/') | Some('_') | Some('-') | Some('.')
                )
            {
                score += 12;
            }
            last_match = Some(index);
            query_index += 1;
        }
    }
    if query_index == query_chars.len() {
        Some(score - target_chars.len() as i64)
    } else {
        None
    }
}

fn is_hidden_path(item: &str) -> bool {
    item.replace('\\', "/")
        .trim_end_matches('/')
        .split('/')
        .any(|segment| segment.len() > 1 && segment.starts_with('.'))
}

pub(crate) fn find_files(
    directory: &str,
    query: &str,
    limit: usize,
    kind: Option<&str>,
    dirs: Option<bool>,
) -> Vec<Value> {
    let query = query.trim();
    let worktree = crate::project::worktree(directory);
    let kind = kind.map(str::to_string).unwrap_or_else(|| {
        if dirs == Some(false) {
            String::from("file")
        } else {
            String::from("all")
        }
    });

    let files: Vec<String> = crate::tools::file_walk::files(&worktree, &[])
        .into_iter()
        .map(|line| line.replace('\\', "/"))
        .collect();
    let mut directory_set: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
    for file in &files {
        let mut current = file.as_str();
        while let Some(index) = current.rfind('/') {
            current = &current[..index];
            if current.is_empty() {
                break;
            }
            directory_set.insert(current.to_string());
        }
    }
    let directories: Vec<String> = directory_set.into_iter().collect();

    let mut items: Vec<String> = match kind.as_str() {
        "file" => files,
        "directory" => directories,
        _ => {
            let mut combined = files;
            combined.extend(directories);
            combined
        }
    };

    let prefer_hidden = query.starts_with('.') || query.contains("/.");
    if query.is_empty() {
        if kind != "file" && !prefer_hidden {
            items.sort();
            items.sort_by_key(|item| is_hidden_path(item));
        }
        items.truncate(limit);
        return items.into_iter().map(Value::String).collect();
    }

    let mut scored: Vec<(i64, String)> = items
        .into_iter()
        .filter_map(|item| fuzzy_score(query, &item).map(|score| (score, item)))
        .collect();
    scored.sort_by(|left, right| {
        right
            .0
            .cmp(&left.0)
            .then_with(|| left.1.len().cmp(&right.1.len()))
            .then_with(|| left.1.cmp(&right.1))
    });
    let mut result: Vec<String> = scored.into_iter().map(|(_, item)| item).collect();
    if kind == "directory" && !prefer_hidden {
        result.sort_by_key(|item| is_hidden_path(item));
    }
    result.truncate(limit);
    result.into_iter().map(Value::String).collect()
}

fn contains(parent: &str, child: &str) -> bool {
    let resolved_parent =
        std::fs::canonicalize(parent).unwrap_or_else(|_| Path::new(parent).to_path_buf());
    let resolved_child =
        std::fs::canonicalize(child).unwrap_or_else(|_| Path::new(child).to_path_buf());
    match pathdiff::diff_paths(&resolved_child, &resolved_parent) {
        Some(rel) => !rel.starts_with(".."),
        None => false,
    }
}

fn build_ignore(worktree: &str) -> Option<ignore::gitignore::Gitignore> {
    let mut builder = ignore::gitignore::GitignoreBuilder::new(worktree);
    let gitignore = Path::new(worktree).join(".gitignore");
    if gitignore.is_file() {
        builder.add(&gitignore);
    }
    let ignore_file = Path::new(worktree).join(".ignore");
    if ignore_file.is_file() {
        builder.add(&ignore_file);
    }
    builder.build().ok()
}

pub(crate) fn list(directory: &str, dir_arg: &str) -> Result<Vec<Value>, ()> {
    let worktree = project::worktree(directory);
    let matcher = if project::is_git(directory) {
        build_ignore(&worktree)
    } else {
        None
    };
    let resolved = if dir_arg.is_empty() {
        directory.to_string()
    } else {
        Path::new(directory)
            .join(dir_arg)
            .to_string_lossy()
            .to_string()
    };
    if !contains(directory, &resolved) && !contains(&worktree, &resolved) {
        return Err(());
    }
    let exclude = [".git", ".DS_Store"];
    let mut nodes: Vec<Value> = Vec::new();
    let Ok(entries) = std::fs::read_dir(&resolved) else {
        return Ok(nodes);
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if exclude.contains(&name.as_str()) {
            continue;
        }
        let full = entry.path();
        let relative = pathdiff::diff_paths(&full, directory)
            .map(|path| path.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();
        let is_dir = entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false);
        let ignored = matcher
            .as_ref()
            .map(|matcher| matcher.matched(&relative, is_dir).is_ignore())
            .unwrap_or(false);
        nodes.push(json!({
            "name": name,
            "path": relative,
            "absolute": full.to_string_lossy(),
            "type": if is_dir { "directory" } else { "file" },
            "ignored": ignored,
        }));
    }
    nodes.sort_by(|a, b| {
        let type_a = a.get("type").and_then(Value::as_str).unwrap_or("");
        let type_b = b.get("type").and_then(Value::as_str).unwrap_or("");
        if type_a != type_b {
            return if type_a == "directory" {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Greater
            };
        }
        let name_a = a.get("name").and_then(Value::as_str).unwrap_or("");
        let name_b = b.get("name").and_then(Value::as_str).unwrap_or("");
        name_a
            .to_lowercase()
            .cmp(&name_b.to_lowercase())
            .then_with(|| name_a.cmp(name_b))
    });
    Ok(nodes)
}

#[cfg(test)]
mod find_files_tests {
    use super::*;

    fn found(directory: &str, session_id: Option<&str>) -> Vec<String> {
        let root = search_root(directory, session_id);
        let values = find_files(&root, "marker", 100, None, None);
        serde_json::from_value(Value::Array(values)).unwrap()
    }

    #[test]
    fn a_cd_via_session_cwd_moves_where_the_at_mention_search_looks() {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let session_id = format!("ses_find_files_cwd_{nonce}");
        crate::session_cwd::reset(&session_id);

        let base_dir = std::env::temp_dir().join(format!("ellmgate-find-files-base-{nonce}"));
        let target_dir = std::env::temp_dir().join(format!("ellmgate-find-files-target-{nonce}"));
        std::fs::create_dir_all(&base_dir).unwrap();
        std::fs::create_dir_all(&target_dir).unwrap();
        std::fs::write(base_dir.join("base-marker.txt"), b"base").unwrap();
        std::fs::write(target_dir.join("target-marker.txt"), b"target").unwrap();
        let base_str = base_dir.to_string_lossy().into_owned();
        let target_str = target_dir.to_string_lossy().into_owned();
        crate::session_cwd::set(&session_id, &base_str, &target_str).unwrap();

        let matches = found(&base_str, Some(&session_id));
        assert!(
            matches.iter().any(|m| m.contains("target-marker.txt")),
            "expected the search to follow the session's live cwd into target_dir: {matches:?}"
        );
        assert!(
            !matches.iter().any(|m| m.contains("base-marker.txt")),
            "the search must not still be rooted at the stale pre-cd directory: {matches:?}"
        );

        let _ = std::fs::remove_dir_all(&base_dir);
        let _ = std::fs::remove_dir_all(&target_dir);
        crate::session_cwd::reset(&session_id);
    }

    #[test]
    fn without_a_session_id_the_search_falls_back_to_the_request_directory() {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base_dir = std::env::temp_dir().join(format!("ellmgate-find-files-nosession-{nonce}"));
        std::fs::create_dir_all(&base_dir).unwrap();
        std::fs::write(base_dir.join("plain-marker.txt"), b"plain").unwrap();
        let base_str = base_dir.to_string_lossy().into_owned();

        let matches = found(&base_str, None);
        assert!(
            matches.iter().any(|m| m.contains("plain-marker.txt")),
            "with no session_id, the request-header directory must still work as before: {matches:?}"
        );

        let _ = std::fs::remove_dir_all(&base_dir);
    }
}

#[cfg(test)]
mod find_text_fallback_tests {
    use super::*;

    #[test]
    fn text_search_returns_ripgrep_shaped_matches_in_process() {
        let root = std::env::temp_dir().join(format!(
            "ellmgate-find-text-fallback-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join(".git")).unwrap();
        std::fs::write(root.join("notes.md"), "first\nfind the marker\n").unwrap();
        std::fs::write(root.join(".git").join("HEAD"), "marker").unwrap();
        let many = "marker\n".repeat(FIND_TEXT_MAX_PER_FILE + 3);
        std::fs::write(root.join("many.txt"), many).unwrap();

        let results = find_text(&root.to_string_lossy(), "marker").unwrap_or_default();
        let notes: Vec<&Value> = results
            .iter()
            .filter(|value| value.pointer("/path/text") == Some(&json!("notes.md")))
            .collect();
        assert_eq!(notes.len(), 1, "{results:?}");
        assert_eq!(notes[0].get("line_number"), Some(&json!(2)));
        assert_eq!(
            notes[0].pointer("/lines/text"),
            Some(&json!("find the marker\n"))
        );
        assert_eq!(
            notes[0].pointer("/submatches/0/start"),
            Some(&json!("find the ".len()))
        );
        let many_hits = results
            .iter()
            .filter(|value| value.pointer("/path/text") == Some(&json!("many.txt")))
            .count();
        assert_eq!(many_hits, FIND_TEXT_MAX_PER_FILE);
        assert!(
            !results.iter().any(|value| value
                .pointer("/path/text")
                .and_then(Value::as_str)
                .is_some_and(|path| path.contains(".git"))),
            "{results:?}"
        );
        let _ = std::fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod binary_extension_tests {
    use super::*;

    #[test]
    fn each_family_is_sorted_and_families_do_not_overlap() {
        let mut seen = std::collections::HashSet::new();
        for family in BINARY_FAMILIES {
            assert!(family.windows(2).all(|pair| pair[0] < pair[1]));
            assert!(family.iter().all(|ext| seen.insert(*ext)), "{family:?}");
        }
        assert!(IMAGE_EXTENSIONS.iter().all(|ext| !seen.contains(ext)));
    }

    #[test]
    fn compiled_media_and_archive_files_count_as_binary() {
        for ext in [
            "exe",
            "wasm",
            "zip",
            "mp4",
            "woff2",
            "sqlite",
            "safetensors",
            "msi",
        ] {
            assert!(has_binary_extension(ext), "{ext}");
        }
    }

    #[test]
    fn scripts_and_source_text_are_left_to_content_sniffing() {
        for ext in ["sh", "ps1", "bat", "rs", "ts", "s", "ll", "wat", "json", ""] {
            assert!(!has_binary_extension(ext), "{ext}");
        }
    }

    #[test]
    fn reading_uses_the_extension_then_the_bytes() {
        let root =
            std::env::temp_dir().join(format!("ellmgate-binary-extension-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("module.WASM"), "plain words").unwrap();
        std::fs::write(
            root.join("deploy.sh"),
            "echo ready
",
        )
        .unwrap();
        std::fs::write(root.join("blob.dat"), [0u8, 1, 2, 3]).unwrap();
        let directory = root.to_string_lossy().into_owned();
        let kind = |name: &str| {
            read(&directory, name).ok().and_then(|value| {
                value
                    .get("type")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
        };
        assert_eq!(kind("module.WASM").as_deref(), Some("binary"));
        assert_eq!(kind("deploy.sh").as_deref(), Some("text"));
        assert_eq!(kind("blob.dat").as_deref(), Some("binary"));
        let _ = std::fs::remove_dir_all(&root);
    }
}
