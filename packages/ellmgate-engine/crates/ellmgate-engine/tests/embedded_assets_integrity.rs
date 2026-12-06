use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

const EMBEDDED_ASSETS: &[(&str, &str)] = &[
    (
        "fixtures/permission/parity-fixtures.json",
        "d6cc7bb2d14f0e609dd6badda6e0d3cd1d15d2d6c854c8187cee3c8b84ff6112",
    ),
    (
        "fixtures/permission/shell-intent-parity-fixtures.json",
        "f2e2adc2c5e6e3e2e41bce2fd61588e14ff5b8924295a6bf5214253cf1b09dad",
    ),
    (
        "prompts/agent/compaction.txt",
        "78c2065bfd2bccc7d617695d0cb42c6ed85672e8c2031e9f46a03d1c0cf0759e",
    ),
    (
        "prompts/agent/explore.txt",
        "a5a5f1521941a6eb98dcdb339baa0a472e520a38a3c64a2565df81d18bab200a",
    ),
    (
        "prompts/agent/harness.txt",
        "8d95e3012938efb39e1beea7397b189017f9a77e77b86fdfa6fe055ed35e78dc",
    ),
    (
        "prompts/agent/summary.txt",
        "06a381f9bb34a870eac9371716c86a95d343ffe38f485c573f6f660ca2680936",
    ),
    (
        "prompts/agent/title.txt",
        "8e98faa426d74c2d1b3e00b8e1767c6ff6e0ae1717b235f8ef374fa77763ee87",
    ),
    (
        "prompts/command/review.txt",
        "a3285da33c8450dd8f5aa690acae7255bcdf75e0bdf22751d216abef054dea91",
    ),
    (
        "prompts/system/family-claude.txt",
        "f149723d7dae09812cbec278c6c4aaf5d8ba5d0897258a74ffcc2579e8cfa2db",
    ),
    (
        "prompts/system/family-gemini.txt",
        "4ee65998e2736457029edbaea8acb7c0079cf91a3b501b3250d87374c2863074",
    ),
    (
        "prompts/system/family-general.txt",
        "2029c764747952e76ea68deec67cf334642f03ad65026e087ad04e376c90d9d6",
    ),
    (
        "prompts/system/family-gpt5.txt",
        "1434a886177aab92e66615d31a62c8d00090ccaf4fb4caca1b19d0375eb8704e",
    ),
    (
        "prompts/system/family-openai.txt",
        "eb0ea437e29c3acffafe92a8c045133eb28f73b29f9b406b5878d5accc766bd0",
    ),
    (
        "tools/apply_patch.txt",
        "1d3232e9a463ddedf556310384571791fa28d9cb80a9d42380f60855fd95c061",
    ),
    (
        "tools/bash.txt",
        "c65bc7562f2f50491591dee7e5f4399bfb15b3e69cd07e55363184ec33455de0",
    ),
    (
        "tools/edit.txt",
        "5e83ef343552acccceddb98406dc3564cab7c6c59091f55c4a5010aa245933d4",
    ),
    (
        "tools/glob.txt",
        "4a2b4ff05fd20fb26887a788fd56061273ea7170fe6f5788bcc14dc3acaeef3a",
    ),
    (
        "tools/grep.txt",
        "99274ffe5545548d7af1ab350ddd6a32d30b5341792b4b18bcdddd829d5ec309",
    ),
    (
        "tools/harness-enter.txt",
        "8a38ee93aed0b622308b137b1ed02242b9c8f92702d307382b2e60bf733ad627",
    ),
    (
        "tools/harness-exit.txt",
        "2a52781e184845c1fb818368c8bd984f0448c40de78e8494cb940edf6f277c03",
    ),
    (
        "tools/hive-mind-search.txt",
        "e66533e1a97e362c2363e6cbf5eb11f5bdc75ca481ebb6296b86c1b7c5407400",
    ),
    (
        "tools/ls.txt",
        "2b016fb64d2f8daebb3d1db6e8f1fd7fb6e555a9479e68821454e7fa37f16066",
    ),
    (
        "tools/office-write.txt",
        "85137e5a6fb6a832606e574cb649b3be94e546942cf60fdcdb4e9c0d95ecdd97",
    ),
    (
        "tools/plan-enter.txt",
        "15b48583e2eb6faf3fd56d00ad13943183f131e4f9a4e12a1b8405f111a5b7aa",
    ),
    (
        "tools/plan-exit.txt",
        "62db1c2d4bb8b2b665433b68c176ef88874baf8d92ec1d410a1169fbe54042fd",
    ),
    (
        "tools/question.txt",
        "2a9e0d37a5b8edab7a4c54c28d28e9903edf8c5a17b4ccebecd4b416244cd73f",
    ),
    (
        "tools/read.txt",
        "a8618c3109ef48338b37923720a3459ab35f396ef1ebe016428b11b20862b221",
    ),
    (
        "tools/recall.txt",
        "42536ac5f7d292eb006b6607ce3bc0e1c00876aabc97f66d6aef2e447ec1cd10",
    ),
    (
        "tools/remember.txt",
        "6cc1d0300c871218a322e3bc1ae1398719591f252f72984f46a8c4ecc2b7f670",
    ),
    (
        "tools/session-search.txt",
        "7a1638e3c51f63b6377327455c57efcea0e42569cc16fa9db0a3ad9db95b5105",
    ),
    (
        "tools/spec-enter.txt",
        "628e3f0de1fe053868864b608def29ccdac629a1eb4d8081431762a9284b3fff",
    ),
    (
        "tools/spec-exit.txt",
        "27a3da0fa6051eae6f918691beaa2439a7bdd2e9c502be9370592e1ab6b5d8db",
    ),
    (
        "tools/task.txt",
        "cb1685628fe5e615b52274d7ee710a7163df03f06453cd72aaed51c74bb86b8f",
    ),
    (
        "tools/teammate.txt",
        "b7de259130b4d251bd5bf1b4868133af06e1cb1607ec21ce7756f047291b1904",
    ),
    (
        "tools/todowrite.txt",
        "26bbf3fb587e36a64c2d35c539a913d067070f4015422459136e745e0834b0d9",
    ),
    (
        "tools/webfetch.txt",
        "0609d426db2d12b743c4ea1f5e13205798df585af4184691fd1dd6ddbb68caa1",
    ),
    (
        "tools/websearch.txt",
        "24cd6058ebcef7335b76973d74870e381a8cdddd825eefdfce7736010255beb2",
    ),
    (
        "tools/write.txt",
        "8c8ba2f3306c3250c29601c6f4b967b0bee55b7268a97a13dd990e8d9dd6cd2c",
    ),
];

fn crate_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn assets_dir() -> PathBuf {
    crate_dir().join("assets")
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn collect_files(root: &Path, dir: &Path, out: &mut BTreeSet<String>) {
    let entries = fs::read_dir(dir).unwrap_or_else(|e| panic!("read_dir {}: {e}", dir.display()));
    for entry in entries {
        let path = entry.expect("dir entry").path();
        if path.is_dir() {
            collect_files(root, &path, out);
        } else {
            let relative = path.strip_prefix(root).expect("asset under root");
            out.insert(
                relative
                    .to_string_lossy()
                    .replace(std::path::MAIN_SEPARATOR, "/"),
            );
        }
    }
}

#[test]
fn every_embedded_asset_matches_its_pinned_sha256() {
    for (asset, expected) in EMBEDDED_ASSETS {
        let bytes = fs::read(assets_dir().join(asset))
            .unwrap_or_else(|e| panic!("embedded asset {asset} unreadable: {e}"));
        assert_eq!(
            &sha256_hex(&bytes),
            expected,
            "embedded asset {asset} changed"
        );
    }
}

#[test]
fn assets_directory_contains_exactly_the_pinned_set() {
    let mut on_disk = BTreeSet::new();
    let root = assets_dir();
    collect_files(&root, &root, &mut on_disk);
    let pinned: BTreeSet<String> = EMBEDDED_ASSETS
        .iter()
        .map(|(asset, _)| (*asset).to_string())
        .collect();
    assert_eq!(on_disk, pinned);
}

fn embedded_paths(text: &str) -> Vec<String> {
    let pattern = regex::Regex::new(r#"include_(?:str|bytes)!\s*\(\s*"([^"]*)""#)
        .expect("include pattern compiles");
    pattern
        .captures_iter(text)
        .filter_map(|captures| captures.get(1).map(|path| path.as_str().to_string()))
        .collect()
}

fn rust_sources() -> Vec<PathBuf> {
    let mut files = Vec::new();
    for dir in ["src", "tests"] {
        let root = crate_dir().join(dir);
        let mut relative = BTreeSet::new();
        collect_files(&root, &root, &mut relative);
        files.extend(
            relative
                .iter()
                .filter(|path| path.ends_with(".rs"))
                .map(|path| root.join(path)),
        );
    }
    files
}

#[test]
fn include_scanner_reads_macros_split_across_lines() {
    let text = "const A: &str =
    include_str!(
        \"../x/ellmgate/src/a.txt\"
    );
const B: &[u8] = include_bytes!(\"b.bin\");";
    assert_eq!(
        embedded_paths(text),
        vec!["../x/ellmgate/src/a.txt", "b.bin"]
    );
}

#[test]
fn no_engine_source_includes_files_from_the_legacy_package() {
    let sources = rust_sources();
    assert!(
        sources.len() > 100,
        "the scan must cover the crate, found {}",
        sources.len()
    );
    for file in sources {
        let text = fs::read_to_string(&file).expect("engine source readable");
        for path in embedded_paths(&text) {
            assert!(
                !path.contains("ellmgate/src"),
                "{} still embeds a legacy package file: {path}",
                file.display()
            );
        }
    }
}
