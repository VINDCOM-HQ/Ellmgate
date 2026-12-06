use std::path::{Path, PathBuf};

const DIRECT_WALL_CLOCK_READS: [&str; 6] = [
    "SystemTime::now(",
    "Utc::now(",
    "Local::now(",
    "OffsetDateTime::now_utc(",
    "OffsetDateTime::now_local(",
    "UNIX_EPOCH.elapsed(",
];

const WALL_CLOCK_READS_THAT_ARE_NOT_CONTROL_TIMES: &[(&str, usize)] = &[
    ("clock.rs", 1),
    ("id_mint.rs", 1),
    ("file.rs", 2),
    ("network_trust.rs", 1),
    ("sandbox/macos.rs", 1),
    ("sandbox/netproxy.rs", 1),
    ("sandbox/state.rs", 1),
];

const CONTROL_FILES_ON_THE_ENGINE_CLOCK: &[&str] = &[
    "config_trust.rs",
    "enrollment/cli.rs",
    "enrollment/client.rs",
    "enrollment/machine.rs",
    "enrollment/managed.rs",
    "enrollment/user_key.rs",
    "enrollment/user_key_env.rs",
    "enrollment/user_key_session.rs",
    "gateway_device_proof.rs",
    "heartbeat.rs",
    "mcp_authorization.rs",
    "memory.rs",
    "provision/outcome.rs",
    "provision/verify.rs",
    "quota_error.rs",
    "retention.rs",
    "runtime_auth.rs",
    "session_export/routes.rs",
    "session_timeout.rs",
    "sign_in_settings.rs",
];

fn source_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("src")
}

fn is_test_source(relative: &str) -> bool {
    relative.ends_with("_tests.rs")
        || relative.ends_with("/tests.rs")
        || relative == "tests.rs"
        || relative.split('/').any(|part| part == "tests")
}

fn relative_name(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .expect("inside the source root")
        .components()
        .map(|part| part.as_os_str().to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join("/")
}

fn production_sources(root: &Path) -> Vec<(String, String)> {
    let mut pending = vec![root.to_path_buf()];
    let mut sources = Vec::new();
    while let Some(dir) = pending.pop() {
        for entry in std::fs::read_dir(&dir).expect("source folder") {
            let path = entry.expect("source entry").path();
            if path.is_dir() {
                pending.push(path);
                continue;
            }
            if path.extension().and_then(|ext| ext.to_str()) != Some("rs") {
                continue;
            }
            let relative = relative_name(root, &path);
            if is_test_source(&relative) {
                continue;
            }
            let text = std::fs::read_to_string(&path).expect("source text");
            sources.push((relative, text));
        }
    }
    sources.sort();
    sources
}

fn direct_reads(text: &str) -> usize {
    DIRECT_WALL_CLOCK_READS
        .iter()
        .map(|read| text.matches(read).count())
        .sum()
}

fn allowed_reads(relative: &str) -> usize {
    WALL_CLOCK_READS_THAT_ARE_NOT_CONTROL_TIMES
        .iter()
        .find(|(name, _)| *name == relative)
        .map_or(0, |(_, count)| *count)
}

#[test]
fn engine_code_reads_the_wall_clock_only_through_the_engine_clock() {
    let sources = production_sources(&source_root());
    assert!(sources.len() > 100, "the source walk found too few files");
    let offenders: Vec<String> = sources
        .iter()
        .filter(|(relative, text)| direct_reads(text) != allowed_reads(relative))
        .map(|(relative, text)| {
            format!(
                "{relative} reads the wall clock directly {} times (allowed {}); use crate::clock::now_ms",
                direct_reads(text),
                allowed_reads(relative)
            )
        })
        .collect();
    assert!(offenders.is_empty(), "{offenders:#?}");
}

#[test]
fn every_allowed_wall_clock_read_still_exists() {
    let sources = production_sources(&source_root());
    for (name, count) in WALL_CLOCK_READS_THAT_ARE_NOT_CONTROL_TIMES {
        let found = sources
            .iter()
            .find(|(relative, _)| relative == name)
            .map(|(_, text)| direct_reads(text));
        assert_eq!(found, Some(*count), "{name}");
    }
}

#[test]
fn control_files_read_now_from_the_engine_clock() {
    let sources = production_sources(&source_root());
    for name in CONTROL_FILES_ON_THE_ENGINE_CLOCK {
        let text = sources
            .iter()
            .find(|(relative, _)| relative == name)
            .map(|(_, text)| text.as_str())
            .unwrap_or_else(|| panic!("{name} is missing"));
        assert!(text.contains("clock::now_ms()"), "{name}");
        assert_eq!(direct_reads(text), 0, "{name}");
    }
}

#[test]
fn the_offset_exists_only_behind_the_test_clock_feature() {
    let clock = include_str!("clock.rs").replace("\r\n", "\n");
    assert!(clock.contains("#[cfg(feature = \"test-clock\")]\npub(crate) mod test_offset;"));
    assert!(clock.contains(
        "#[cfg(not(feature = \"test-clock\"))]\npub fn now_ms() -> u64 {\n    system_now_ms()\n}"
    ));
    assert!(clock.contains(
        "#[cfg(feature = \"test-clock\")]\npub fn now_ms() -> u64 {\n    system_now_ms().saturating_add(test_offset::current_offset_ms())\n}"
    ));
    assert_eq!(clock.matches("current_offset_ms").count(), 1);
}
