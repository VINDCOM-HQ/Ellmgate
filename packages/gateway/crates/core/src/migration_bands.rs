use std::collections::BTreeMap;
use std::path::Path;

use anyhow::{Context, Result, bail};
use sqlx::PgPool;

pub struct MigrationBand {
    pub set_name: &'static str,
    pub directory: &'static str,
    pub reserved_first: i64,
    pub reserved_last: i64,
    pub grandfathered: &'static [i64],
}

impl MigrationBand {
    pub fn admits(&self, version: i64) -> bool {
        self.grandfathered.contains(&version)
            || (version >= self.reserved_first && version <= self.reserved_last)
    }

    pub fn next_free_version(&self, taken: &BTreeMap<i64, String>) -> Option<i64> {
        (self.reserved_first..=self.reserved_last).find(|v| !taken.contains_key(v))
    }
}

pub const CORE_BAND: MigrationBand = MigrationBand {
    set_name: "gateway core",
    directory: "packages/gateway/migrations",
    reserved_first: 1000,
    reserved_last: 1999,
    grandfathered: &[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 20],
};

pub const ENTERPRISE_BAND: MigrationBand = MigrationBand {
    set_name: "gateway enterprise",
    directory: "ee/gateway-enterprise/migrations",
    reserved_first: 2000,
    reserved_last: 2999,
    grandfathered: &[12, 13, 14, 15, 16, 17, 18, 19],
};

const _: () = assert!(CORE_BAND.reserved_first <= CORE_BAND.reserved_last);
const _: () = assert!(ENTERPRISE_BAND.reserved_first <= ENTERPRISE_BAND.reserved_last);
const _: () = assert!(CORE_BAND.reserved_last < ENTERPRISE_BAND.reserved_first);

pub const RELOCATED_CORE_MIGRATIONS: [(i64, &str); 2] =
    [(12, "mcp user credentials"), (13, "mcp oauth transactions")];

pub fn scan_migration_versions(dir: &Path) -> Result<BTreeMap<i64, String>> {
    let entries = std::fs::read_dir(dir).with_context(|| format!("reading {}", dir.display()))?;

    let mut found: BTreeMap<i64, String> = BTreeMap::new();
    for entry in entries {
        let entry = entry.with_context(|| format!("reading entry in {}", dir.display()))?;
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }

        let file_name = entry.file_name().to_string_lossy().into_owned();
        let parts: Vec<&str> = file_name.splitn(2, '_').collect();
        if parts.len() != 2 || !parts[1].ends_with(".sql") {
            continue;
        }

        let version: i64 = parts[0].parse().with_context(|| {
            format!(
                "migration {file_name} in {} has a non-integer version prefix; sqlx refuses to \
                 resolve the directory when any file is shaped this way",
                dir.display()
            )
        })?;

        if let Some(existing) = found.insert(version, file_name.clone()) {
            bail!(
                "migrations {existing} and {file_name} in {} both claim version {version}",
                dir.display()
            );
        }
    }

    Ok(found)
}

pub fn assert_set_within_band(dir: &Path, band: &MigrationBand) -> Result<()> {
    let found = scan_migration_versions(dir)?;

    for (version, file_name) in &found {
        if !band.admits(*version) {
            let suggestion = band
                .next_free_version(&found)
                .map(|v| format!("{v}"))
                .unwrap_or_else(|| {
                    format!(
                        "none free — the {}..={} band is exhausted, reserve a new band",
                        band.reserved_first, band.reserved_last
                    )
                });
            bail!(
                "migration {file_name} claims version {version}, which is outside the version \
                 space reserved for the {} migration set. The gateway runs the core and \
                 enterprise migration sets against one database and one shared _sqlx_migrations \
                 ledger, so their versions must never overlap. {} owns {}..={} (plus \
                 grandfathered {:?}). Renumber this migration to {}.",
                band.set_name,
                band.set_name,
                band.reserved_first,
                band.reserved_last,
                band.grandfathered,
                suggestion
            );
        }
    }

    Ok(())
}

pub fn assert_sets_disjoint(
    left_dir: &Path,
    left_band: &MigrationBand,
    right_dir: &Path,
    right_band: &MigrationBand,
) -> Result<()> {
    let left = scan_migration_versions(left_dir)?;
    let right = scan_migration_versions(right_dir)?;

    let collisions: Vec<String> = left
        .iter()
        .filter_map(|(version, left_file)| {
            right
                .get(version)
                .map(|right_file| format!("version {version}: {left_file} vs {right_file}"))
        })
        .collect();

    if !collisions.is_empty() {
        bail!(
            "the {} and {} migration sets both claim these versions in the shared \
             _sqlx_migrations ledger, which makes the gateway abort at boot: {}",
            left_band.set_name,
            right_band.set_name,
            collisions.join("; ")
        );
    }

    Ok(())
}

pub fn assert_versions_disjoint(
    left_band: &MigrationBand,
    left_versions: &[i64],
    right_band: &MigrationBand,
    right_versions: &[i64],
) -> Result<()> {
    let mut collisions: Vec<i64> = left_versions
        .iter()
        .filter(|v| right_versions.contains(v))
        .copied()
        .collect();
    collisions.sort_unstable();
    collisions.dedup();

    if !collisions.is_empty() {
        bail!(
            "the compiled {} and {} migration sets both claim version(s) {:?}. They share one \
             _sqlx_migrations ledger, so applying them would corrupt migration state. Renumber \
             the offending migrations into their set's reserved band ({} owns {}..={}, {} owns \
             {}..={}) and redeploy.",
            left_band.set_name,
            right_band.set_name,
            collisions,
            left_band.set_name,
            left_band.reserved_first,
            left_band.reserved_last,
            right_band.set_name,
            right_band.reserved_first,
            right_band.reserved_last
        );
    }

    Ok(())
}

pub async fn reconcile_relocated_core_migrations(pool: &PgPool) -> Result<Vec<i64>> {
    let ledger_exists: bool =
        sqlx::query_scalar("SELECT to_regclass('public._sqlx_migrations') IS NOT NULL")
            .fetch_one(pool)
            .await
            .context("checking for the sqlx migration ledger")?;

    if !ledger_exists {
        return Ok(Vec::new());
    }

    let mut reclaimed = Vec::new();
    for (version, description) in RELOCATED_CORE_MIGRATIONS {
        let removed = sqlx::query(
            "DELETE FROM _sqlx_migrations WHERE version = $1 AND description = $2 AND success",
        )
        .bind(version)
        .bind(description)
        .execute(pool)
        .await
        .context("releasing a relocated core migration version")?;

        if removed.rows_affected() > 0 {
            reclaimed.push(version);
        }
    }

    Ok(reclaimed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bands_do_not_overlap_each_other() {
        for version in CORE_BAND.grandfathered {
            assert!(
                !ENTERPRISE_BAND.admits(*version),
                "core {version} in ent band"
            );
        }
        for version in ENTERPRISE_BAND.grandfathered {
            assert!(!CORE_BAND.admits(*version), "ent {version} in core band");
        }
    }

    #[test]
    fn band_admits_grandfathered_and_reserved_only() {
        assert!(CORE_BAND.admits(11));
        assert!(CORE_BAND.admits(1000));
        assert!(CORE_BAND.admits(1999));
        assert!(!CORE_BAND.admits(12));
        assert!(CORE_BAND.admits(20));
        assert!(!CORE_BAND.admits(2000));
        assert!(ENTERPRISE_BAND.admits(19));
        assert!(!ENTERPRISE_BAND.admits(20));
        assert!(ENTERPRISE_BAND.admits(2000));
        assert!(!ENTERPRISE_BAND.admits(21));
        assert!(!ENTERPRISE_BAND.admits(1000));
    }

    #[test]
    fn relocated_versions_belong_to_the_enterprise_band() {
        for (version, _) in RELOCATED_CORE_MIGRATIONS {
            assert!(ENTERPRISE_BAND.admits(version));
            assert!(!CORE_BAND.admits(version));
        }
    }

    #[test]
    fn disjoint_versions_reports_every_collision() {
        let err = assert_versions_disjoint(&CORE_BAND, &[1, 12, 13], &ENTERPRISE_BAND, &[12, 13])
            .expect_err("overlapping sets must be rejected");
        let message = format!("{err}");
        assert!(message.contains("12"), "{message}");
        assert!(message.contains("13"), "{message}");

        assert_versions_disjoint(&CORE_BAND, &[1, 1000], &ENTERPRISE_BAND, &[12, 2000])
            .expect("disjoint sets must be accepted");
    }

    fn scratch_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "gateway-band-{tag}-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or_default()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn colliding_version_across_the_two_sets_is_rejected() {
        let core_dir = scratch_dir("core");
        let enterprise_dir = scratch_dir("enterprise");
        std::fs::write(core_dir.join("0011_message_tool_events.sql"), "SELECT 1;").unwrap();
        std::fs::write(core_dir.join("0012_mcp_user_credentials.sql"), "SELECT 1;").unwrap();
        std::fs::write(
            enterprise_dir.join("0012_enterprise_runtime.sql"),
            "SELECT 1;",
        )
        .unwrap();

        let err = assert_sets_disjoint(&core_dir, &CORE_BAND, &enterprise_dir, &ENTERPRISE_BAND)
            .expect_err("a version claimed by both sets must be rejected");
        let message = format!("{err}");
        assert!(message.contains("version 12"), "{message}");
        assert!(
            message.contains("0012_mcp_user_credentials.sql"),
            "{message}"
        );
        assert!(message.contains("0012_enterprise_runtime.sql"), "{message}");

        std::fs::remove_file(core_dir.join("0012_mcp_user_credentials.sql")).unwrap();
        std::fs::write(core_dir.join("1000_mcp_user_credentials.sql"), "SELECT 1;").unwrap();
        assert_sets_disjoint(&core_dir, &CORE_BAND, &enterprise_dir, &ENTERPRISE_BAND)
            .expect("relocating into the core band resolves the collision");

        std::fs::remove_dir_all(&core_dir).unwrap();
        std::fs::remove_dir_all(&enterprise_dir).unwrap();
    }

    #[test]
    fn a_stray_file_fails_rather_than_a_stale_hand_written_list() {
        let dir = scratch_dir("stray");
        std::fs::write(dir.join("2000_enterprise_next.sql"), "SELECT 1;").unwrap();
        assert_set_within_band(&dir, &ENTERPRISE_BAND).expect("in-band file is accepted");

        std::fs::write(dir.join("0021_enterprise_sneaked_in.sql"), "SELECT 1;").unwrap();
        let err =
            assert_set_within_band(&dir, &ENTERPRISE_BAND).expect_err("stray must be rejected");
        assert!(
            format!("{err}").contains("0021_enterprise_sneaked_in.sql"),
            "{err}"
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn out_of_band_migration_is_rejected_with_a_free_version() {
        let dir = std::env::temp_dir().join(format!(
            "gateway-band-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or_default()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("1000_first.sql"), "SELECT 1;").unwrap();
        std::fs::write(dir.join("0014_stray.sql"), "SELECT 1;").unwrap();

        let err = assert_set_within_band(&dir, &CORE_BAND).expect_err("stray must be rejected");
        let message = format!("{err}");
        assert!(message.contains("0014_stray.sql"), "{message}");
        assert!(message.contains("1001"), "{message}");

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
