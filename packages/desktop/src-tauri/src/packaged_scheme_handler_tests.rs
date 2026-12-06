use std::path::PathBuf;

use serde_json::json;

use super::*;

const PACKAGED_ENTRY: &str = "[Desktop Entry]\nType=Application\nName=Ellmgate\nExec=ellmgate %u\nIcon=ellmgate\nTerminal=false\nMimeType=x-scheme-handler/ellmgate;\n";

struct ScratchSystem {
    root: PathBuf,
}

impl ScratchSystem {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("ellmgate-scheme-handler-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("share/applications")).expect("applications dir");
        std::fs::create_dir_all(root.join("bin")).expect("bin dir");
        std::fs::create_dir_all(root.join("dev")).expect("dev dir");
        Self { root }
    }

    fn data_dirs(&self) -> Vec<PathBuf> {
        vec![self.root.join("share")]
    }

    fn bin(&self) -> PathBuf {
        self.root.join("bin")
    }

    fn installed_app(&self) -> PathBuf {
        let app = self.bin().join("ellmgate");
        std::fs::write(&app, b"app").expect("installed app");
        app
    }

    fn dev_app(&self) -> PathBuf {
        let app = self.root.join("dev/ellmgate");
        std::fs::write(&app, b"dev").expect("dev app");
        app
    }

    fn write_entry(&self, name: &str, contents: &str) {
        std::fs::write(self.root.join("share/applications").join(name), contents)
            .expect("desktop entry");
    }
}

impl Drop for ScratchSystem {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn ellmgate_scheme() -> Vec<String> {
    vec!["ellmgate".to_owned()]
}

#[test]
fn the_packaged_entry_names_its_program_and_scheme() {
    let entry = parse_desktop_entry(PACKAGED_ENTRY).expect("entry");
    assert_eq!(
        entry,
        DesktopEntry {
            program: "ellmgate".to_owned(),
            mime_types: vec!["x-scheme-handler/ellmgate".to_owned()],
        }
    );
    assert!(entry.handles_scheme("ellmgate"));
    assert!(!entry.handles_scheme("other"));
}

#[test]
fn keys_outside_the_desktop_entry_group_are_ignored() {
    let contents = "[Desktop Action New]\nExec=other\nMimeType=x-scheme-handler/ellmgate;\n";
    assert_eq!(parse_desktop_entry(contents), None);
    let mixed = "[Desktop Entry]\nExec=ellmgate %u\n[Desktop Action New]\nMimeType=x-scheme-handler/ellmgate;\n";
    let entry = parse_desktop_entry(mixed).expect("entry");
    assert!(!entry.handles_scheme("ellmgate"));
}

#[test]
fn a_hidden_entry_handles_nothing() {
    let contents = format!("{PACKAGED_ENTRY}Hidden=true\n");
    assert_eq!(parse_desktop_entry(&contents), None);
}

#[test]
fn quoted_programs_and_spaced_keys_are_read() {
    let contents = "[Desktop Entry]\nExec = \"/opt/Ellmgate App/ellmgate\" %u\nMimeType = text/plain; X-Scheme-Handler/Ellmgate ;\n";
    let entry = parse_desktop_entry(contents).expect("entry");
    assert_eq!(entry.program, "/opt/Ellmgate App/ellmgate");
    assert!(entry.handles_scheme("ellmgate"));
}

#[test]
fn an_entry_without_a_program_is_skipped() {
    assert_eq!(
        parse_desktop_entry("[Desktop Entry]\nExec=\nMimeType=x-scheme-handler/ellmgate;\n"),
        None
    );
}

#[test]
fn schemes_come_from_either_desktop_config_shape() {
    assert_eq!(
        configured_schemes(&json!({ "desktop": { "schemes": ["ellmgate"] } })),
        ellmgate_scheme()
    );
    assert_eq!(
        configured_schemes(&json!({ "desktop": [{ "schemes": ["one"] }, { "schemes": ["two"] }] })),
        vec!["one".to_owned(), "two".to_owned()]
    );
    assert!(configured_schemes(&json!({})).is_empty());
}

#[test]
fn data_dirs_fall_back_to_the_xdg_defaults() {
    let defaults = vec![
        PathBuf::from("/usr/local/share"),
        PathBuf::from("/usr/share"),
    ];
    assert_eq!(data_dirs(None), defaults);
    assert_eq!(data_dirs(Some("  ")), defaults);
    assert_eq!(
        data_dirs(Some("/opt/share:relative/share::/usr/share")),
        vec![PathBuf::from("/opt/share"), PathBuf::from("/usr/share")]
    );
}

#[test]
fn the_search_path_keeps_absolute_directories_only() {
    assert!(search_path(None).is_empty());
    assert_eq!(
        search_path(Some("/usr/bin:.:bin:/bin")),
        vec![PathBuf::from("/usr/bin"), PathBuf::from("/bin")]
    );
}

#[test]
fn the_installed_entry_covers_the_installed_app() {
    let system = ScratchSystem::new();
    let app = system.installed_app();
    system.write_entry("Ellmgate.desktop", PACKAGED_ENTRY);
    assert!(schemes_handled_by_installed_entries(
        &system.data_dirs(),
        &[system.bin()],
        &app,
        &ellmgate_scheme(),
    ));
}

#[test]
fn an_absolute_exec_path_covers_the_same_binary() {
    let system = ScratchSystem::new();
    let app = system.installed_app();
    let entry = format!(
        "[Desktop Entry]\nExec=\"{}\" %u\nMimeType=x-scheme-handler/ellmgate;\n",
        app.display()
    );
    system.write_entry("Ellmgate.desktop", &entry);
    assert!(schemes_handled_by_installed_entries(
        &system.data_dirs(),
        &[],
        &app,
        &ellmgate_scheme(),
    ));
}

#[test]
fn a_build_outside_the_package_still_registers_itself() {
    let system = ScratchSystem::new();
    system.installed_app();
    let dev = system.dev_app();
    system.write_entry("Ellmgate.desktop", PACKAGED_ENTRY);
    assert!(!schemes_handled_by_installed_entries(
        &system.data_dirs(),
        &[system.bin()],
        &dev,
        &ellmgate_scheme(),
    ));
}

#[test]
fn without_the_installed_entry_the_app_registers_itself() {
    let system = ScratchSystem::new();
    let app = system.installed_app();
    assert!(!schemes_handled_by_installed_entries(
        &system.data_dirs(),
        &[system.bin()],
        &app,
        &ellmgate_scheme(),
    ));
}

#[test]
fn an_entry_without_the_scheme_does_not_cover_it() {
    let system = ScratchSystem::new();
    let app = system.installed_app();
    system.write_entry(
        "Ellmgate.desktop",
        "[Desktop Entry]\nExec=ellmgate %u\nMimeType=text/plain;\n",
    );
    assert!(!schemes_handled_by_installed_entries(
        &system.data_dirs(),
        &[system.bin()],
        &app,
        &ellmgate_scheme(),
    ));
}

#[test]
fn files_that_are_not_desktop_entries_are_ignored() {
    let system = ScratchSystem::new();
    let app = system.installed_app();
    system.write_entry("Ellmgate.desktop.dpkg-new", PACKAGED_ENTRY);
    system.write_entry(
        "mimeinfo.cache",
        "[MIME Cache]\nx-scheme-handler/ellmgate=Ellmgate.desktop;\n",
    );
    assert!(!schemes_handled_by_installed_entries(
        &system.data_dirs(),
        &[system.bin()],
        &app,
        &ellmgate_scheme(),
    ));
}

#[test]
fn a_bare_program_missing_from_the_search_path_does_not_match() {
    let system = ScratchSystem::new();
    let app = system.installed_app();
    system.write_entry("Ellmgate.desktop", PACKAGED_ENTRY);
    assert!(!schemes_handled_by_installed_entries(
        &system.data_dirs(),
        &[system.root.join("dev")],
        &app,
        &ellmgate_scheme(),
    ));
}

#[test]
fn every_configured_scheme_must_be_covered() {
    let system = ScratchSystem::new();
    let app = system.installed_app();
    system.write_entry("Ellmgate.desktop", PACKAGED_ENTRY);
    assert!(!schemes_handled_by_installed_entries(
        &system.data_dirs(),
        &[system.bin()],
        &app,
        &["ellmgate".to_owned(), "other".to_owned()],
    ));
}
