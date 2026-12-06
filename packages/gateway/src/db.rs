pub use gateway_core::db::*;

#[must_use]
pub fn core_migrator() -> sqlx::migrate::Migrator {
    sqlx::migrate!("./migrations")
}

#[cfg(test)]
mod migrations_guard {
    use gateway_core::migration_bands::{CORE_BAND, assert_set_within_band};
    use std::path::{Path, PathBuf};

    fn core_migrations_dir() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations")
    }

    #[test]
    fn migrations_do_not_create_database_roles() {
        let migrations_dir = core_migrations_dir();
        let entries = std::fs::read_dir(&migrations_dir)
            .unwrap_or_else(|e| panic!("read migrations dir {:?}: {e}", migrations_dir));
        for entry in entries {
            let entry = entry.expect("dir entry");
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("sql") {
                continue;
            }
            let content = std::fs::read_to_string(&path)
                .unwrap_or_else(|e| panic!("read migration {:?}: {e}", path));
            assert!(
                !content.contains("CREATE ROLE"),
                "migration {:?} must not CREATE ROLE — provision roles as database admin",
                path.file_name().unwrap_or_default()
            );
        }
    }

    #[test]
    fn migrations_stay_within_the_core_version_band() {
        assert_set_within_band(&core_migrations_dir(), &CORE_BAND)
            .unwrap_or_else(|e| panic!("{e}"));
    }

    #[test]
    fn compiled_migrators_agree_with_the_reserved_bands() {
        let core: Vec<i64> = super::core_migrator().iter().map(|m| m.version).collect();
        for version in &core {
            assert!(
                CORE_BAND.admits(*version),
                "compiled core migrator carries version {version}, outside the core band"
            );
        }
    }
}
