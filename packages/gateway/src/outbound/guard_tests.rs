use std::path::{Path, PathBuf};

use regex::Regex;

const TEST_ONLY_FILES: &[&str] = &[
    "mcp_test_server.rs",
    "scripted_provider.rs",
    "test_admin.rs",
    "proof_harness.rs",
    "pdf_fixture.rs",
];
const TEST_ONLY_DIRS: &[&str] = &["tests", "benchmarks", "testing", "outbound", "target"];
const ALWAYS_FORBIDDEN: &[&str] = &[
    "reqwest::Client::builder(",
    "reqwest::Client::new(",
    "reqwest::Client::default(",
    "reqwest::ClientBuilder::new(",
    ".no_proxy()",
    "danger_accept_invalid_certs",
    "danger_accept_invalid_hostnames",
    "aws_config::from_env(",
];

fn rust_files(root: &Path, found: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if path.is_dir() {
            if !TEST_ONLY_DIRS.contains(&name.as_str()) {
                rust_files(&path, found);
            }
        } else if name.ends_with(".rs")
            && !name.ends_with("_tests.rs")
            && name != "tests.rs"
            && !TEST_ONLY_FILES.contains(&name.as_str())
        {
            found.push(path);
        }
    }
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

pub(super) fn without_test_items(source: &str) -> String {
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

pub(super) fn violations(source: &str) -> Vec<String> {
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
    let aws_loader = Regex::new(r"aws_config::defaults\(").expect("aws");
    let compact: String = production.chars().filter(|c| !c.is_whitespace()).collect();
    if aws_loader.is_match(&production)
        && !compact.contains("outbound::current().aws_http_client()")
    {
        found.push(String::from(
            "aws_config::defaults( without the shared outbound HTTP client",
        ));
    }
    found
}

fn scanned_roots() -> Vec<PathBuf> {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    vec![manifest.join("src"), manifest.join("crates")]
}

#[test]
fn every_outbound_http_client_is_built_by_the_shared_builder() {
    let mut files = Vec::new();
    for root in scanned_roots() {
        rust_files(&root, &mut files);
    }
    assert!(files.len() > 100, "scanned only {} files", files.len());
    let offenders: Vec<String> = files
        .iter()
        .filter_map(|path| {
            let source = std::fs::read_to_string(path).ok()?;
            let hits = violations(&source);
            (!hits.is_empty()).then(|| format!("{}: {}", path.display(), hits.join(", ")))
        })
        .collect();
    assert!(
        offenders.is_empty(),
        "build outbound HTTP clients with crate::outbound::client_builder() so the operator proxy and CA apply:\n{}",
        offenders.join("\n")
    );
}

#[test]
fn the_guard_flags_each_way_of_bypassing_the_shared_builder() {
    for planted in [
        "fn f() { let _ = reqwest::Client::new(); }",
        "fn f() { let _ = reqwest::Client::builder().build(); }",
        "use reqwest::Client;\nfn f() { let _ = Client::builder().build(); }",
        "use reqwest::{Client, Url};\nfn f() { let _ = Client::new(); }",
        "fn f(b: reqwest::ClientBuilder) { let _ = b.no_proxy(); }",
        "fn f(b: reqwest::ClientBuilder) { let _ = b.danger_accept_invalid_certs(true); }",
        "async fn f() { let _ = aws_config::defaults(v).load().await; }",
    ] {
        assert!(!violations(planted).is_empty(), "{planted}");
    }
}

#[test]
fn the_guard_accepts_the_shared_aws_client_however_it_is_formatted() {
    let source = "async fn f() {
    let client = crate::outbound::current()
        .aws_http_client()?;
    let _ = aws_config::defaults(v).http_client(client);
}";
    assert!(violations(source).is_empty(), "{:?}", violations(source));
}

#[test]
fn the_guard_ignores_test_only_items_and_the_shared_builder() {
    let source = "fn live() { let _ = crate::outbound::client_builder().build(); }\n\
        #[cfg(test)]\nmod tests { fn t() { let _ = reqwest::Client::new(); let s = \"}\"; } }\n\
        #[cfg(any(test, feature = \"testing\"))]\nfn helper() { let _ = reqwest::Client::new(); }\n\
        #[cfg(test)]\n#[path = \"x_tests.rs\"]\nmod x_tests;\n\
        fn after() {}\n\
        use redis::Client as RedisClient;\nfn r() { let _ = RedisClient::open(\"redis://x\"); }";
    assert!(violations(source).is_empty(), "{:?}", violations(source));
    assert!(without_test_items(source).contains("fn after()"));
}
