use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

const SCANNED_SOURCE_DIRECTORIES: &[&str] =
    &["src", "crates/core/src", "crates/process-limits/src"];
const SCANNED_SOURCE_FILES: &[&str] = &["build.rs"];
const MINIMUM_SCANNED_FILES: usize = 100;

const ENTERPRISE_IDENTIFIERS: &[&str] = &[
    "courier",
    "hivemind",
    "hive_mind",
    "HIVEMIND_",
    "subject_context",
    "subject-context",
    "OutboundMasker",
    "mask_terms",
    "TermSpec",
    "TermMasker",
    "build_term_fragment",
    "GATEWAY_REQUEST_LOG_ENABLED",
    "ENTRA_TENANT_TEMPLATE",
    "microsoftonline",
    "accounts.google",
    "enterprise_wiki_context",
    "enterprise-wiki-context",
    "bot_delegation",
    "BOT_TOOL_CEILING",
    "from_claims",
    "bhid",
    "btools",
    "verified_bot_delegation",
    "admit_verified_bot_delegation",
    "LogShipper",
    "ShipperOptions",
    "platform_log::ship",
    "GATEWAY_LOG_SHIPPING_ENABLED",
    "GATEWAY_LOG_SHIPPING_LEVEL",
    "internal/v1/gateway/logs",
];

const PERMANENT_COMMUNITY_CONTROLS: &[&str] = &[
    "strip_enterprise_wiki_context_messages",
    "<enterprise-wiki-context>",
    "hivemind_unavailable",
];

const REQUIRED_COMMUNITY_CONTROLS: &[&str] = &["strip_enterprise_wiki_context_messages"];

const EXPECTED_HITS: &[(&str, &str)] = &[
    ("crates/core/src/auth.rs", "bot_delegation"),
    ("crates/core/src/bot_delegation.rs", "bot_delegation"),
    ("crates/core/src/lib.rs", "bot_delegation"),
    ("src/auth.rs", "bot_delegation"),
    ("src/delegation_scope.rs", "bot_delegation"),
    ("src/device_assertion/bot.rs", "bot_delegation"),
    ("src/device_assertion/mod.rs", "bot_delegation"),
    ("src/extensions.rs", "bot_delegation"),
    (
        "src/routes/chat/request_log.rs",
        "GATEWAY_REQUEST_LOG_ENABLED",
    ),
    ("src/routes/mod.rs", "bot_delegation"),
];

const TOOL_SEAM_EXPECTED_HITS: &[(&str, &str)] = &[];

const TEST_ONLY_DIRECTORY_NAMES: &[&str] = &["tests", "test_support"];
const TEST_ONLY_FILE_NAMES: &[&str] = &["tests.rs", "test_support.rs"];
const TEST_ONLY_FILE_SUFFIX: &str = "_tests.rs";
const CFG_TEST_ATTRIBUTE: &str = "#[cfg(test)]";
const MODULE_ROOT_STEMS: &[&str] = &["mod", "lib", "main"];

struct TestModule {
    name: String,
    path_attribute: Option<String>,
}

struct ItemSpan {
    end: usize,
    module: Option<TestModule>,
}

struct ParsedFile {
    path: PathBuf,
    production: String,
    test_modules: Vec<TestModule>,
}

struct SourceFile {
    relative: String,
    production: String,
}

struct CrateScan {
    files: Vec<SourceFile>,
    unreadable: Vec<String>,
}

fn is_identifier_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn utf8_width(lead: u8) -> usize {
    match lead {
        0x00..=0x7f => 1,
        0xc0..=0xdf => 2,
        0xe0..=0xef => 3,
        _ => 4,
    }
}

fn line_end(bytes: &[u8], at: usize) -> usize {
    bytes[at..]
        .iter()
        .position(|byte| *byte == b'\n')
        .map_or(bytes.len(), |offset| at + offset)
}

fn block_comment_end(bytes: &[u8], at: usize) -> usize {
    let mut depth = 0usize;
    let mut index = at;
    while index < bytes.len() {
        if bytes[index..].starts_with(b"/*") {
            depth += 1;
            index += 2;
        } else if bytes[index..].starts_with(b"*/") {
            depth = depth.saturating_sub(1);
            index += 2;
            if depth == 0 {
                return index;
            }
        } else {
            index += 1;
        }
    }
    bytes.len()
}

fn string_end(bytes: &[u8], open_quote: usize) -> usize {
    let mut index = open_quote + 1;
    while index < bytes.len() {
        match bytes[index] {
            b'\\' => index += 2,
            b'"' => return index + 1,
            _ => index += 1,
        }
    }
    bytes.len()
}

fn raw_string_end(bytes: &[u8], hashes_start: usize) -> Option<usize> {
    let hashes = bytes[hashes_start..]
        .iter()
        .take_while(|byte| **byte == b'#')
        .count();
    let quote = hashes_start + hashes;
    if bytes.get(quote) != Some(&b'"') {
        return None;
    }
    let closing: Vec<u8> = std::iter::once(b'"')
        .chain(std::iter::repeat_n(b'#', hashes))
        .collect();
    let body = quote + 1;
    Some(
        bytes[body..]
            .windows(closing.len())
            .position(|window| window == closing.as_slice())
            .map_or(bytes.len(), |offset| body + offset + closing.len()),
    )
}

fn char_literal_end(bytes: &[u8], open: usize) -> Option<usize> {
    let next = *bytes.get(open + 1)?;
    if next == b'\\' {
        let search_from = (open + 3).min(bytes.len());
        return bytes[search_from..]
            .iter()
            .position(|byte| *byte == b'\'')
            .map(|offset| search_from + offset + 1);
    }
    let close = open + 1 + utf8_width(next);
    (bytes.get(close) == Some(&b'\'')).then_some(close + 1)
}

fn non_code_end(bytes: &[u8], at: usize) -> Option<usize> {
    let rest = &bytes[at..];
    if rest.starts_with(b"//") {
        return Some(line_end(bytes, at));
    }
    if rest.starts_with(b"/*") {
        return Some(block_comment_end(bytes, at));
    }
    if at > 0 && is_identifier_byte(bytes[at - 1]) {
        return None;
    }
    match rest {
        [b'"', ..] => Some(string_end(bytes, at)),
        [b'\'', ..] => char_literal_end(bytes, at),
        [b'b', b'"', ..] => Some(string_end(bytes, at + 1)),
        [b'b', b'\'', ..] => char_literal_end(bytes, at + 1),
        [b'r', b'"' | b'#', ..] => raw_string_end(bytes, at + 1),
        [b'b', b'r', b'"' | b'#', ..] => raw_string_end(bytes, at + 2),
        _ => None,
    }
}

fn delimited_end(bytes: &[u8], open: usize, opener: u8, closer: u8) -> usize {
    let mut depth = 0usize;
    let mut index = open;
    while index < bytes.len() {
        if let Some(end) = non_code_end(bytes, index) {
            index = end;
            continue;
        }
        if bytes[index] == opener {
            depth += 1;
        } else if bytes[index] == closer {
            depth = depth.saturating_sub(1);
            if depth == 0 {
                return index + 1;
            }
        }
        index += 1;
    }
    bytes.len()
}

fn path_attribute_value(attribute: &str) -> Option<String> {
    let inner = attribute.trim_start_matches("#[").trim_start();
    if !inner.starts_with("path") {
        return None;
    }
    inner.split('"').nth(1).map(str::to_string)
}

fn declared_module_name(header: &str) -> Option<String> {
    let words: Vec<&str> = header
        .split_whitespace()
        .filter(|word| !word.starts_with("pub"))
        .collect();
    match words.as_slice() {
        ["mod", name, ..] => Some(name.trim_end_matches(';').to_string()),
        _ => None,
    }
}

fn test_item_span(source: &str, start: usize) -> ItemSpan {
    let bytes = source.as_bytes();
    let mut index = start;
    let mut path_attribute = None;
    loop {
        while index < bytes.len() && bytes[index].is_ascii_whitespace() {
            index += 1;
        }
        if !bytes[index..].starts_with(b"#[") {
            break;
        }
        let end = delimited_end(bytes, index + 1, b'[', b']');
        path_attribute = path_attribute.or_else(|| path_attribute_value(&source[index..end]));
        index = end;
    }
    let header_start = index;
    let mut depth = 0usize;
    while index < bytes.len() {
        if let Some(end) = non_code_end(bytes, index) {
            index = end;
            continue;
        }
        match bytes[index] {
            b'(' | b'[' => depth += 1,
            b')' | b']' => depth = depth.saturating_sub(1),
            b'{' if depth == 0 => {
                return ItemSpan {
                    end: delimited_end(bytes, index, b'{', b'}'),
                    module: None,
                };
            }
            b';' | b',' if depth == 0 => {
                let module =
                    declared_module_name(&source[header_start..index]).map(|name| TestModule {
                        name,
                        path_attribute: path_attribute.clone(),
                    });
                return ItemSpan {
                    end: index + 1,
                    module,
                };
            }
            b'}' if depth == 0 => {
                return ItemSpan {
                    end: index,
                    module: None,
                };
            }
            _ => {}
        }
        index += 1;
    }
    ItemSpan {
        end: bytes.len(),
        module: None,
    }
}

fn strip_test_items(source: &str) -> (String, Vec<TestModule>) {
    let bytes = source.as_bytes();
    let mut kept: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut modules = Vec::new();
    let mut index = 0;
    while index < bytes.len() {
        if let Some(end) = non_code_end(bytes, index) {
            kept.extend_from_slice(&bytes[index..end]);
            index = end;
            continue;
        }
        if bytes[index..].starts_with(CFG_TEST_ATTRIBUTE.as_bytes()) {
            let item = test_item_span(source, index + CFG_TEST_ATTRIBUTE.len());
            modules.extend(item.module);
            index = item.end;
            continue;
        }
        kept.push(bytes[index]);
        index += 1;
    }
    (String::from_utf8_lossy(&kept).into_owned(), modules)
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn is_test_only_file_name(name: &str) -> bool {
    TEST_ONLY_FILE_NAMES.contains(&name) || name.ends_with(TEST_ONLY_FILE_SUFFIX)
}

fn is_test_only_directory_name(name: &str) -> bool {
    TEST_ONLY_DIRECTORY_NAMES.contains(&name)
}

fn rust_files_under(directory: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return Vec::new();
    };
    entries
        .flatten()
        .flat_map(|entry| {
            let path = entry.path();
            let name = file_name(&path);
            if path.is_dir() {
                if is_test_only_directory_name(&name) {
                    Vec::new()
                } else {
                    rust_files_under(&path)
                }
            } else if name.ends_with(".rs") && !is_test_only_file_name(&name) {
                vec![path]
            } else {
                Vec::new()
            }
        })
        .collect()
}

fn canonical(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn module_children_directory(file: &Path) -> PathBuf {
    let parent = file.parent().map(Path::to_path_buf).unwrap_or_default();
    let stem = file
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default();
    if MODULE_ROOT_STEMS.contains(&stem.as_str()) {
        parent
    } else {
        parent.join(stem)
    }
}

fn test_module_files(declaring_file: &Path, module: &TestModule) -> Vec<PathBuf> {
    match &module.path_attribute {
        Some(relative) => {
            let parent = declaring_file
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_default();
            vec![canonical(&parent.join(relative))]
        }
        None => {
            let base = module_children_directory(declaring_file);
            vec![
                canonical(&base.join(format!("{}.rs", module.name))),
                canonical(&base.join(&module.name).join("mod.rs")),
            ]
        }
    }
}

fn relative_display(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

fn parse_file(path: PathBuf) -> Result<ParsedFile, String> {
    let source =
        std::fs::read_to_string(&path).map_err(|error| format!("{}: {error}", path.display()))?;
    let (production, test_modules) = strip_test_items(&source);
    Ok(ParsedFile {
        path,
        production,
        test_modules,
    })
}

fn manifest_dir() -> PathBuf {
    std::env::var_os("CARGO_MANIFEST_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")))
}

fn scan_crate() -> CrateScan {
    let root = canonical(&manifest_dir());
    let candidates: Vec<PathBuf> = SCANNED_SOURCE_DIRECTORIES
        .iter()
        .flat_map(|directory| rust_files_under(&root.join(directory)))
        .chain(
            SCANNED_SOURCE_FILES
                .iter()
                .map(|file| root.join(file))
                .filter(|path| path.is_file()),
        )
        .map(|path| canonical(&path))
        .collect();
    let (parsed, failures): (Vec<_>, Vec<_>) = candidates
        .into_iter()
        .map(parse_file)
        .partition(Result::is_ok);
    let parsed: Vec<ParsedFile> = parsed.into_iter().filter_map(Result::ok).collect();
    let unreadable: Vec<String> = failures.into_iter().filter_map(Result::err).collect();
    let test_only_files: BTreeSet<PathBuf> = parsed
        .iter()
        .flat_map(|file| {
            file.test_modules
                .iter()
                .flat_map(|module| test_module_files(&file.path, module))
        })
        .collect();
    let test_only_directories: Vec<PathBuf> = test_only_files
        .iter()
        .map(|file| module_children_directory(file))
        .collect();
    let files = parsed
        .into_iter()
        .filter(|file| !test_only_files.contains(&file.path))
        .filter(|file| {
            !test_only_directories
                .iter()
                .any(|directory| file.path.starts_with(directory))
        })
        .map(|file| SourceFile {
            relative: relative_display(&root, &file.path),
            production: file.production,
        })
        .collect();
    CrateScan { files, unreadable }
}

fn mask_permanent_controls(production: &str) -> String {
    PERMANENT_COMMUNITY_CONTROLS
        .iter()
        .fold(production.to_string(), |text, control| {
            text.replace(control, " ")
        })
}

fn contains_identifier(text: &str, lowercase_text: &str, identifier: &str) -> bool {
    if identifier
        .chars()
        .any(|character| character.is_ascii_uppercase())
    {
        text.contains(identifier)
    } else {
        lowercase_text.contains(identifier)
    }
}

fn identifiers_in(production: &str) -> Vec<&'static str> {
    let masked = mask_permanent_controls(production);
    let lowercase = masked.to_ascii_lowercase();
    ENTERPRISE_IDENTIFIERS
        .iter()
        .copied()
        .filter(|identifier| contains_identifier(&masked, &lowercase, identifier))
        .collect()
}

fn actual_hits(scan: &CrateScan) -> BTreeSet<(String, String)> {
    scan.files
        .iter()
        .flat_map(|file| {
            identifiers_in(&format!(
                "{}
{}",
                file.relative, file.production
            ))
            .into_iter()
            .map(|identifier| (file.relative.clone(), identifier.to_string()))
        })
        .collect()
}

fn all_expected_hits() -> impl Iterator<Item = &'static (&'static str, &'static str)> {
    EXPECTED_HITS.iter().chain(TOOL_SEAM_EXPECTED_HITS.iter())
}

fn expected_hits() -> BTreeSet<(String, String)> {
    all_expected_hits()
        .map(|(file, identifier)| (file.to_string(), identifier.to_string()))
        .collect()
}

fn as_allowlist_lines(hits: &BTreeSet<(String, String)>) -> String {
    hits.iter()
        .map(|(file, identifier)| format!("    (\"{file}\", \"{identifier}\"),"))
        .collect::<Vec<_>>()
        .join("\n")
}

#[test]
fn every_production_source_is_read_and_the_scan_covers_the_crate() {
    let scan = scan_crate();
    assert!(
        scan.unreadable.is_empty(),
        "unreadable sources:\n{}",
        scan.unreadable.join("\n")
    );
    assert!(
        scan.files.len() >= MINIMUM_SCANNED_FILES,
        "scanned only {} production files",
        scan.files.len()
    );
}

#[test]
fn no_unlisted_enterprise_identifier_appears_in_community_production_sources() {
    let unlisted: BTreeSet<(String, String)> = actual_hits(&scan_crate())
        .difference(&expected_hits())
        .cloned()
        .collect();
    assert!(
        unlisted.is_empty(),
        "Enterprise identifiers in Community production sources; move the code behind an extension seam into the Enterprise edition:\n{}",
        as_allowlist_lines(&unlisted)
    );
}

#[test]
fn every_listed_enterprise_hit_still_occurs_so_the_allowlist_only_shrinks() {
    let stale: BTreeSet<(String, String)> = expected_hits()
        .difference(&actual_hits(&scan_crate()))
        .cloned()
        .collect();
    assert!(
        stale.is_empty(),
        "remove these entries from EXPECTED_HITS or TOOL_SEAM_EXPECTED_HITS, they no longer occur:\n{}",
        as_allowlist_lines(&stale)
    );
}

#[test]
fn expected_hits_name_only_denied_identifiers_without_duplicates() {
    let unknown: Vec<&str> = all_expected_hits()
        .map(|(_, identifier)| *identifier)
        .filter(|identifier| !ENTERPRISE_IDENTIFIERS.contains(identifier))
        .collect();
    assert!(unknown.is_empty(), "unknown identifiers: {unknown:?}");
    assert_eq!(
        expected_hits().len(),
        all_expected_hits().count(),
        "EXPECTED_HITS and TOOL_SEAM_EXPECTED_HITS have duplicate entries"
    );
}

#[test]
fn strip_enterprise_wiki_context_messages_stays_a_permanent_community_control() {
    let scan = scan_crate();
    let missing: Vec<&str> = REQUIRED_COMMUNITY_CONTROLS
        .iter()
        .copied()
        .filter(|control| {
            !scan
                .files
                .iter()
                .any(|file| file.production.contains(control))
        })
        .collect();
    assert!(
        missing.is_empty(),
        "Community controls missing from production sources: {missing:?}"
    );
}

#[test]
fn permanent_community_controls_never_count_as_enterprise_hits() {
    let source = "pub fn strip_enterprise_wiki_context_messages() -> bool { \"<enterprise-wiki-context>\".is_empty() }";
    assert!(
        identifiers_in(source).is_empty(),
        "{:?}",
        identifiers_in(source)
    );
    assert_eq!(
        identifiers_in("fn fetch_enterprise_wiki_context() {}"),
        vec!["enterprise_wiki_context"]
    );
    assert!(identifiers_in("BadRequest(\"hivemind_unavailable\".into())").is_empty());
    assert_eq!(identifiers_in("fn hivemind_client() {}"), vec!["hivemind"]);
}

#[test]
fn lowercase_identifiers_match_any_case_and_mixed_case_identifiers_match_exactly() {
    assert_eq!(identifiers_in("struct HiveMindClient;"), vec!["hivemind"]);
    assert!(identifiers_in("struct outboundmasker;").is_empty());
    assert_eq!(
        identifiers_in("struct OutboundMasker;"),
        vec!["OutboundMasker"]
    );
}

#[test]
fn cfg_test_inline_modules_and_items_are_not_production_source() {
    let source = "fn kept() {}\n#[cfg(test)]\nmod tests {\n    fn courier() { let brace = '{'; let text = \"}}\"; let raw = r#\"}\"#; }\n}\n#[cfg(test)]\nuse crate::courier;\nfn also_kept() {}\n";
    let (production, modules) = strip_test_items(source);
    assert!(production.contains("fn kept()"), "{production}");
    assert!(production.contains("fn also_kept()"), "{production}");
    assert!(!production.contains("courier"), "{production}");
    assert!(modules.is_empty());
}

#[test]
fn cfg_test_external_module_declarations_are_resolved_as_test_only_files() {
    let source = "#[cfg(test)]\n#[path = \"router_soak.rs\"]\nmod soak;\n#[cfg(test)]\npub(crate) mod hot_path;\nmod kept;\n";
    let (production, modules) = strip_test_items(source);
    assert!(production.contains("mod kept;"), "{production}");
    let declared: Vec<(String, Option<String>)> = modules
        .iter()
        .map(|module| (module.name.clone(), module.path_attribute.clone()))
        .collect();
    assert_eq!(
        declared,
        vec![
            ("soak".to_string(), Some("router_soak.rs".to_string())),
            ("hot_path".to_string(), None),
        ]
    );
    let declaring = Path::new("src").join("perf.rs");
    assert_eq!(
        test_module_files(&declaring, &modules[1]),
        vec![
            canonical(&Path::new("src").join("perf").join("hot_path.rs")),
            canonical(
                &Path::new("src")
                    .join("perf")
                    .join("hot_path")
                    .join("mod.rs")
            ),
        ]
    );
}

#[test]
fn test_named_files_and_directories_are_not_production_source() {
    assert!(is_test_only_file_name("auth_tests.rs"));
    assert!(is_test_only_file_name("tests.rs"));
    assert!(is_test_only_file_name("test_support.rs"));
    assert!(!is_test_only_file_name("auth.rs"));
    assert!(is_test_only_directory_name("tests"));
    assert!(is_test_only_directory_name("test_support"));
    assert!(!is_test_only_directory_name("routes"));
}

#[test]
fn the_moved_log_shipping_code_is_denied_in_community_sources() {
    assert_eq!(
        identifiers_in("use ellmgate_platform_log::ship::{LogShipper, ShipperOptions};"),
        vec!["LogShipper", "ShipperOptions", "platform_log::ship"]
    );
    assert_eq!(
        identifiers_in(
            "const ON: &str = \"GATEWAY_LOG_SHIPPING_ENABLED\"; const LEVEL: &str = \"GATEWAY_LOG_SHIPPING_LEVEL\"; const PATH: &str = \"/internal/v1/gateway/logs\";"
        ),
        vec![
            "GATEWAY_LOG_SHIPPING_ENABLED",
            "GATEWAY_LOG_SHIPPING_LEVEL",
            "internal/v1/gateway/logs"
        ]
    );
}

#[test]
fn the_moved_bot_delegation_parser_is_denied_in_community_sources() {
    assert_eq!(
        identifiers_in(
            "pub const BOT_TOOL_CEILING: [&str; 1] = [\"recall\"]; fn from_claims() {} struct WireAct { bhid: String } fn tools() -> &'static str { \"btools\" }"
        ),
        vec!["BOT_TOOL_CEILING", "from_claims", "bhid", "btools"]
    );
    assert_eq!(
        identifiers_in("fn verified_bot_delegation() {} fn admit_verified_bot_delegation() {}"),
        vec![
            "bot_delegation",
            "verified_bot_delegation",
            "admit_verified_bot_delegation"
        ]
    );
}

#[test]
fn file_paths_count_as_production_source_for_identifier_matching() {
    assert_eq!(
        identifiers_in(
            "src/courier.rs
pub fn run() {}"
        ),
        vec!["courier"]
    );
}
