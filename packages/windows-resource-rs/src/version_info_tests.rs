use super::*;

const ENGINE: Binary<'static> = Binary {
    shipped_name: "ellmgate-engine",
    file_description: "Ellmgate engine",
};

fn tauri_bundle() -> serde_json::Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("desktop")
        .join("src-tauri")
        .join("tauri.conf.json");
    let text = std::fs::read_to_string(&path).expect("read tauri.conf.json");
    serde_json::from_str(&text).expect("parse tauri.conf.json")
}

fn tauri_prod() -> serde_json::Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("desktop")
        .join("src-tauri")
        .join("tauri.prod.conf.json");
    let text = std::fs::read_to_string(&path).expect("read tauri.prod.conf.json");
    serde_json::from_str(&text).expect("parse tauri.prod.conf.json")
}

#[test]
fn every_string_field_is_pinned() {
    let info = VersionInfo::new(&ENGINE, "1.2.3").expect("version info");
    assert_eq!(
        info.string_fields(),
        vec![
            ("CompanyName", String::from("VINDCOM")),
            ("FileDescription", String::from("Ellmgate engine")),
            ("FileVersion", String::from("1.2.3")),
            ("InternalName", String::from("ellmgate-engine")),
            (
                "LegalCopyright",
                String::from("Copyright © 2025–2026 VINDCOM. All rights reserved.")
            ),
            ("OriginalFilename", String::from("ellmgate-engine.exe")),
            ("ProductName", String::from("Ellmgate")),
            ("ProductVersion", String::from("1.2.3")),
        ]
    );
    assert_eq!(info.numeric_version(), [1, 2, 3, 0]);
}

#[test]
fn a_pre_release_or_local_build_keeps_its_full_version_text_and_its_numeric_core() {
    for version in ["2.0.0-beta.4", "0.1.0+local"] {
        let info = VersionInfo::new(&ENGINE, version).expect("version info");
        let fields = info.string_fields();
        assert!(fields.contains(&("FileVersion", version.to_string())));
        assert!(fields.contains(&("ProductVersion", version.to_string())));
    }
    assert_eq!(
        VersionInfo::new(&ENGINE, "2.0.0-beta.4")
            .expect("version info")
            .numeric_version(),
        [2, 0, 0, 0]
    );
}

#[test]
fn the_branding_matches_the_desktop_bundle() {
    let bundle = tauri_bundle();
    assert_eq!(bundle["bundle"]["publisher"], COMPANY_NAME);
    assert_eq!(bundle["bundle"]["copyright"], LEGAL_COPYRIGHT);
    assert_eq!(tauri_prod()["productName"], PRODUCT_NAME);
}

#[test]
fn the_app_icon_is_the_desktop_release_icon() {
    let icon = crate::app_icon();
    assert!(icon.ends_with(Path::new("prod").join("icon.ico")));
    let bytes = std::fs::read(&icon).expect("read the app icon");
    assert_eq!(bytes.get(..4), Some(&[0u8, 0, 1, 0][..]));
    let prod_icons = tauri_prod()["bundle"]["icon"].clone();
    assert!(
        prod_icons
            .as_array()
            .expect("icon list")
            .iter()
            .any(|entry| entry == "icons/prod/icon.ico")
    );
}

#[test]
fn the_resource_script_carries_the_icon_and_every_field() {
    let info = VersionInfo::new(
        &Binary {
            shipped_name: "ellmgate-netproxy",
            file_description: "Ellmgate network proxy",
        },
        "3.4.5",
    )
    .expect("version info");
    let script = info.rc_source(Path::new("C:\\icons\\a \"b\".ico"));
    let lines: Vec<&str> = script.lines().collect();
    assert_eq!(lines.first(), Some(&"#pragma code_page(65001)"));
    assert!(lines.contains(&"1 ICON \"C:\\\\icons\\\\a \"\"b\"\".ico\""));
    assert!(lines.contains(&"FILEVERSION 3,4,5,0"));
    assert!(lines.contains(&"PRODUCTVERSION 3,4,5,0"));
    assert!(lines.contains(&"FILEOS 0x40004"));
    assert!(lines.contains(&"FILETYPE 0x1"));
    assert!(lines.contains(&"    BLOCK \"040904B0\""));
    assert!(lines.contains(&"    VALUE \"Translation\", 0x409, 1200"));
    for (key, value) in info.string_fields() {
        let line = format!("      VALUE \"{key}\", \"{value}\"");
        assert!(lines.contains(&line.as_str()), "{line}");
    }
    assert_eq!(
        lines.iter().filter(|line| line.trim() == "BEGIN").count(),
        lines.iter().filter(|line| line.trim() == "END").count()
    );
}

#[test]
fn quotes_in_a_description_are_doubled_for_the_resource_compiler() {
    let info = VersionInfo::new(
        &Binary {
            shipped_name: "ellmgate-tui",
            file_description: "Ellmgate \"terminal\"",
        },
        "1.0.0",
    )
    .expect("version info");
    assert!(
        info.rc_source(Path::new("icon.ico"))
            .contains("VALUE \"FileDescription\", \"Ellmgate \"\"terminal\"\"\"")
    );
}

#[test]
fn a_version_part_beyond_a_resource_field_is_refused() {
    let error = VersionInfo::new(&ENGINE, "1.65536.0").expect_err("too large");
    assert!(error.contains("65536"), "{error}");
    assert!(VersionInfo::new(&ENGINE, "65535.65535.65535").is_ok());
}

#[test]
fn an_invalid_binary_or_version_is_refused() {
    for shipped_name in ["", "ellmgate-engine.exe", "bin/ellmgate-engine", "bin\\x"] {
        let binary = Binary {
            shipped_name,
            file_description: "Ellmgate engine",
        };
        assert!(
            VersionInfo::new(&binary, "1.0.0").is_err(),
            "{shipped_name}"
        );
    }
    for file_description in ["", "  ", "line\nbreak"] {
        let binary = Binary {
            shipped_name: "ellmgate-engine",
            file_description,
        };
        assert!(
            VersionInfo::new(&binary, "1.0.0").is_err(),
            "{file_description:?}"
        );
    }
    assert!(VersionInfo::new(&ENGINE, "1.0").is_err());
}
