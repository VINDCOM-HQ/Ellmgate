use std::path::{Path, PathBuf};

use crate::protected_roots::normalised;

#[cfg(windows)]
pub const RECORD_FILE: &str = "write-grants.txt";
const MAX_RECORDED: usize = 4096;

pub fn parse(text: &str) -> Vec<PathBuf> {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.contains('\0'))
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .fold(Vec::new(), |found: Vec<PathBuf>, path| {
            if found.iter().any(|seen| same(seen, &path)) {
                found
            } else {
                found.into_iter().chain(std::iter::once(path)).collect()
            }
        })
}

pub fn render(paths: &[PathBuf]) -> String {
    paths
        .iter()
        .map(|path| format!("{}\n", path.to_string_lossy()))
        .collect()
}

fn same(left: &Path, right: &Path) -> bool {
    normalised(&left.to_string_lossy()) == normalised(&right.to_string_lossy())
}

pub fn with_added(recorded: &[PathBuf], added: &[PathBuf]) -> Vec<PathBuf> {
    let merged: Vec<PathBuf> = recorded.iter().chain(added.iter()).cloned().collect();
    let unique = parse(&render(&merged));
    let skip = unique.len().saturating_sub(MAX_RECORDED);
    unique.into_iter().skip(skip).collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CleanupPlan {
    pub remove: Vec<PathBuf>,
    pub keep: Vec<PathBuf>,
}

pub fn plan_cleanup(recorded: &[PathBuf], keep: &[PathBuf]) -> CleanupPlan {
    let (kept, removed): (Vec<PathBuf>, Vec<PathBuf>) = recorded
        .iter()
        .cloned()
        .partition(|path| keep.iter().any(|wanted| same(wanted, path)));
    CleanupPlan {
        remove: removed,
        keep: kept,
    }
}

pub fn describe(plan: &CleanupPlan, apply: bool) -> String {
    let verb = if apply { "removed" } else { "would remove" };
    let lines: String = plan
        .remove
        .iter()
        .map(|path| format!("{verb}: {}\n", path.to_string_lossy()))
        .collect();
    let summary = if apply {
        format!(
            "{} folders cleaned, {} kept",
            plan.remove.len(),
            plan.keep.len()
        )
    } else {
        format!(
            "dry run: {} folders would be cleaned, {} kept; run again with --apply to remove the entries",
            plan.remove.len(),
            plan.keep.len()
        )
    };
    format!("{lines}{summary}")
}

#[cfg(windows)]
pub fn record_path() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|root| root.is_absolute())
        .map(|root| root.join("Ellmgate").join("sandbox").join(RECORD_FILE))
}

#[cfg(windows)]
pub fn read_recorded() -> Vec<PathBuf> {
    record_path()
        .and_then(|path| std::fs::read_to_string(path).ok())
        .map(|text| parse(&text))
        .unwrap_or_default()
}

#[cfg(windows)]
pub fn write_recorded(paths: &[PathBuf]) -> anyhow::Result<()> {
    use anyhow::Context;
    let path = record_path().ok_or_else(|| anyhow::anyhow!("LOCALAPPDATA is not set"))?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).context("creating the grant record folder")?;
    }
    let temporary = path.with_extension("tmp");
    std::fs::write(&temporary, render(paths)).context("writing the grant record")?;
    std::fs::rename(&temporary, &path).context("replacing the grant record")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(values: &[&str]) -> Vec<PathBuf> {
        values.iter().map(PathBuf::from).collect()
    }

    #[cfg(windows)]
    const A: &str = r"C:\work\a";
    #[cfg(windows)]
    const B: &str = r"C:\work\b";
    #[cfg(not(windows))]
    const A: &str = "/work/a";
    #[cfg(not(windows))]
    const B: &str = "/work/b";

    #[test]
    fn the_record_keeps_each_folder_once_and_drops_relative_lines() {
        let text = format!("{A}\n\nrelative\n{A}\n{B}\n");
        assert_eq!(parse(&text), paths(&[A, B]));
        assert_eq!(parse(&render(&paths(&[A, B]))), paths(&[A, B]));
    }

    #[test]
    fn adding_a_folder_already_recorded_changes_nothing() {
        let recorded = paths(&[A]);
        assert_eq!(with_added(&recorded, &paths(&[A])), recorded);
        assert_eq!(with_added(&recorded, &paths(&[B])), paths(&[A, B]));
    }

    #[test]
    fn cleanup_removes_only_folders_no_longer_in_policy() {
        let plan = plan_cleanup(&paths(&[A, B]), &paths(&[B]));
        assert_eq!(plan.remove, paths(&[A]));
        assert_eq!(plan.keep, paths(&[B]));
        let everything = plan_cleanup(&paths(&[A, B]), &[]);
        assert_eq!(everything.remove, paths(&[A, B]));
    }

    #[test]
    fn a_dry_run_says_what_it_would_remove_and_how_to_apply_it() {
        let plan = plan_cleanup(&paths(&[A, B]), &paths(&[B]));
        let dry = describe(&plan, false);
        assert!(dry.contains("would remove"), "{dry}");
        assert!(dry.contains("--apply"), "{dry}");
        let applied = describe(&plan, true);
        assert!(applied.contains("removed:"), "{applied}");
        assert!(!applied.contains("--apply"), "{applied}");
    }
}
