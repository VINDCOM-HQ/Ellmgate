use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use regex::Regex;
use serde::Deserialize;

const CATALOGUE: &str =
    include_str!("../../../platform-core/test/fixtures/internal-api/console-gateway.routes.json");

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CatalogueDocument {
    routes: Vec<CatalogueRoute>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CatalogueRoute {
    callee: String,
    method: String,
    path: String,
}

fn catalogue() -> Vec<CatalogueRoute> {
    serde_json::from_str::<CatalogueDocument>(CATALOGUE)
        .expect("catalogue parses")
        .routes
}

fn template(path: &str) -> String {
    let without_query = path.split('?').next().unwrap_or(path);
    let without_suffix = without_query.replace("{suffix}", "");
    let placeholders = Regex::new(r"\{[^}]*\}").expect("regex");
    placeholders
        .replace_all(&without_suffix, "{}")
        .trim_end_matches('/')
        .to_string()
}

fn production_sources(dir: &Path, found: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            if !matches!(
                name.as_str(),
                "tests" | "test_support" | "target" | "benchmarks"
            ) {
                production_sources(&path, found);
            }
        } else if name.ends_with(".rs")
            && !name.ends_with("_tests.rs")
            && name != "tests.rs"
            && !name.starts_with("test_")
        {
            found.push(path);
        }
    }
}

fn strip_test_modules(source: &str) -> &str {
    source
        .split("#[cfg(test)]\nmod tests {")
        .next()
        .unwrap_or(source)
}

fn console_paths_called_by_the_gateway() -> BTreeSet<String> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut files = Vec::new();
    production_sources(&root.join("src"), &mut files);
    production_sources(&root.join("crates"), &mut files);
    let absolute = Regex::new(r#"(/internal/v1/gateway/[A-Za-z0-9{}_./-]+)"#).expect("regex");
    let prefixed = Regex::new(r#"\{(?:CONSOLE_INTERNAL_PREFIX|prefix)\}(/[A-Za-z0-9{}_./-]+)"#)
        .expect("regex");
    let relative =
        Regex::new(r#"console_url\(\s*[^,]+,\s*(?:&format!\(\s*)?"(/[^"]+)""#).expect("regex");
    let mut paths = BTreeSet::new();
    for file in files {
        let source = std::fs::read_to_string(&file).expect("source reads");
        let source = strip_test_modules(&source);
        for capture in absolute.captures_iter(source) {
            paths.insert(template(&capture[1]));
        }
        for capture in prefixed.captures_iter(source) {
            paths.insert(template(&format!("/internal/v1/gateway{}", &capture[1])));
        }
        for capture in relative.captures_iter(source) {
            paths.insert(template(&format!("/internal/v1/gateway{}", &capture[1])));
        }
    }
    paths
}

#[test]
fn every_console_path_the_gateway_calls_has_a_handler_in_the_catalogue() {
    let served: BTreeSet<String> = catalogue()
        .iter()
        .filter(|route| route.callee == "console")
        .map(|route| template(&route.path))
        .collect();
    let called = console_paths_called_by_the_gateway();
    assert!(
        called.len() > 40,
        "the scan found too few console paths: {called:?}"
    );
    let missing: Vec<&String> = called.difference(&served).collect();
    assert!(missing.is_empty(), "no console handler for {missing:?}");
}

#[test]
fn the_gateway_serves_exactly_the_console_facing_routes_in_the_catalogue() {
    let catalogued: BTreeSet<(String, String)> = catalogue()
        .iter()
        .filter(|route| route.callee == "gateway")
        .map(|route| (route.method.clone(), route.path.clone()))
        .collect();
    let served: BTreeSet<(String, String)> = crate::routes::console_internal::ROUTES
        .iter()
        .map(|(method, path)| ((*method).to_string(), (*path).to_string()))
        .collect();
    assert_eq!(served, catalogued);
}

#[test]
fn the_scan_normalises_templates_and_queries() {
    assert_eq!(
        template("/internal/v1/gateway/default-persona?app={}"),
        "/internal/v1/gateway/default-persona"
    );
    assert_eq!(
        template("/internal/v1/gateway/session-exports/{id}{suffix}"),
        "/internal/v1/gateway/session-exports/{}"
    );
    assert_eq!(
        template("/internal/v1/gateway/users/{userId}/quota/records"),
        "/internal/v1/gateway/users/{}/quota/records"
    );
}
