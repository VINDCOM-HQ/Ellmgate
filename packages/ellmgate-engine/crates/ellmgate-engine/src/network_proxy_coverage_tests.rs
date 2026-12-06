use std::path::{Path, PathBuf};

use regex::Regex;

const OUTBOUND_MODULE: &str = "network_proxy.rs";
const TEST_ONLY_FILES: &[&str] = &[
    "test_store.rs",
    "test_storage_guard.rs",
    "test_workspace_guard.rs",
    "shell_cwd_probe_test_support.rs",
    "testing/mcp_gateway_test_server/mod.rs",
    "testing/mcp_gateway_test_server/model.rs",
    "testing/mcp_gateway_test_server/handlers.rs",
    "testing/mcp_gateway_test_server/contract_binding.rs",
];
const ALWAYS_FORBIDDEN: &[&str] = &[
    "reqwest::Client::builder(",
    "reqwest::Client::new(",
    "reqwest::Client::default(",
    "reqwest::ClientBuilder::new(",
    ".no_proxy()",
    "danger_accept_invalid_certs",
    "danger_accept_invalid_hostnames",
];

fn source_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            source_files(&path, out);
        } else if path.extension().is_some_and(|extension| extension == "rs") {
            out.push(path);
        }
    }
}

fn relative(root: &Path, file: &Path) -> String {
    file.strip_prefix(root)
        .map(|path| path.to_string_lossy().replace('\\', "/"))
        .unwrap_or_default()
}

fn is_test_file(relative: &str) -> bool {
    let name = relative.rsplit('/').next().unwrap_or(relative);
    name.ends_with("_tests.rs")
        || name == "tests.rs"
        || name.starts_with("tests_")
        || TEST_ONLY_FILES.contains(&relative)
}

fn skip_literal(bytes: &[u8], start: usize) -> usize {
    let mut index = start + 1;
    while index < bytes.len() {
        match bytes[index] {
            b'\\' => index += 2,
            b'"' => return index + 1,
            _ => index += 1,
        }
    }
    index
}

fn block_end(bytes: &[u8], open: usize) -> usize {
    let mut depth = 0_usize;
    let mut index = open;
    while index < bytes.len() {
        match bytes[index] {
            b'"' => {
                index = skip_literal(bytes, index);
                continue;
            }
            b'\'' if bytes.get(index + 2) == Some(&b'\'') => {
                index += 3;
                continue;
            }
            b'{' => depth += 1,
            b'}' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return index + 1;
                }
            }
            _ => {}
        }
        index += 1;
    }
    bytes.len()
}

fn without_test_items(source: &str) -> String {
    let markers = Regex::new(r"#\[cfg\(\s*(test|any\(\s*test\s*,[^\]]*)\)\]").expect("marker");
    let bytes = source.as_bytes();
    let mut kept = String::new();
    let mut cursor = 0;
    for found in markers.find_iter(source) {
        if found.start() < cursor {
            continue;
        }
        kept.push_str(&source[cursor..found.start()]);
        let rest = &bytes[found.end()..];
        let semicolon = rest.iter().position(|byte| *byte == b';');
        let brace = rest.iter().position(|byte| *byte == b'{');
        cursor = match (semicolon, brace) {
            (Some(semi), Some(open)) if semi < open => found.end() + semi + 1,
            (_, Some(open)) => block_end(bytes, found.end() + open),
            (Some(semi), None) => found.end() + semi + 1,
            (None, None) => bytes.len(),
        };
    }
    if cursor < source.len() {
        kept.push_str(&source[cursor..]);
    }
    kept
}

fn violations(source: &str) -> Vec<String> {
    let production = without_test_items(source);
    let mut found: Vec<String> = ALWAYS_FORBIDDEN
        .iter()
        .filter(|pattern| production.contains(*pattern))
        .map(|pattern| (*pattern).to_string())
        .collect();
    let imports_client =
        Regex::new(r"use\s+reqwest::(Client\b|\{[^}]*\bClient\b)").expect("import");
    let bare = Regex::new(r"\bClient::(new|builder|default)\(").expect("bare");
    if imports_client.is_match(&production) {
        found.extend(
            bare.find_iter(&production)
                .map(|hit| hit.as_str().to_string()),
        );
    }
    found
}

#[test]
fn http_clients_are_built_only_by_the_outbound_module() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    source_files(&root, &mut files);
    let mut offenders = Vec::new();
    for file in files {
        let relative = relative(&root, &file);
        if relative == OUTBOUND_MODULE || is_test_file(&relative) {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&file) else {
            continue;
        };
        for violation in violations(&text) {
            offenders.push(format!("{relative}: {violation}"));
        }
    }
    assert!(
        offenders.is_empty(),
        "build HTTP clients through crate::network_proxy::builder: {offenders:?}"
    );
}

#[test]
fn the_guard_catches_every_forbidden_construction_and_ignores_test_items() {
    for pattern in ALWAYS_FORBIDDEN {
        assert_eq!(
            violations(&format!("fn f() {{ x{pattern} }}")).len(),
            1,
            "{pattern}"
        );
    }
    assert_eq!(
        violations("use reqwest::{Client, Url};\nfn f() { Client::builder().build(); }"),
        vec![String::from("Client::builder(")]
    );
    assert!(
        violations("#[cfg(test)]\nmod tests {\n    fn f() { reqwest::Client::new(); }\n}\n")
            .is_empty()
    );
    assert!(violations("fn f() { crate::network_proxy::builder().build(); }").is_empty());
}
