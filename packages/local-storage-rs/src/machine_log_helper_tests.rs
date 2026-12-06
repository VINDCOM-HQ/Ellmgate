use std::cell::Cell;

use super::*;

struct FakeHelper {
    exit_code: Option<i32>,
    runs: Cell<u32>,
}

impl FakeHelper {
    fn exiting(exit_code: Option<i32>) -> Self {
        Self {
            exit_code,
            runs: Cell::new(0),
        }
    }
}

impl HelperRunner for FakeHelper {
    fn run(&self) -> Option<i32> {
        self.runs.set(self.runs.get() + 1);
        self.exit_code
    }
}

fn own_folder() -> PathBuf {
    PathBuf::from("/machine-logs/1000")
}

fn denied() -> io::Error {
    io::Error::from(io::ErrorKind::PermissionDenied)
}

#[test]
fn the_helper_lives_at_the_fixed_root_owned_install_path() {
    if cfg!(target_os = "macos") {
        assert_eq!(
            LOG_FOLDER_HELPER,
            "/Library/Application Support/ellmgate/bin/ellmgate-logdir"
        );
    } else {
        assert_eq!(LOG_FOLDER_HELPER, "/usr/libexec/ellmgate/ellmgate-logdir");
    }
}

#[test]
fn exit_codes_map_to_created_foreign_or_unavailable() {
    assert_eq!(helper_result(Some(0)), HelperResult::Created);
    assert_eq!(helper_result(Some(6)), HelperResult::Foreign);
    assert_eq!(helper_result(Some(10)), HelperResult::Unmarked);
    for other in [
        None,
        Some(1),
        Some(2),
        Some(3),
        Some(4),
        Some(5),
        Some(7),
        Some(8),
        Some(126),
        Some(127),
    ] {
        assert_eq!(helper_result(other), HelperResult::Unavailable, "{other:?}");
    }
}

#[test]
fn a_created_folder_lets_the_client_claim_it() {
    let helper = FakeHelper::exiting(Some(0));
    create_after_refusal_with(&own_folder(), denied(), Some(own_folder()), &helper)
        .expect("created");
    assert_eq!(helper.runs.get(), 1);
}

#[test]
fn a_foreign_folder_is_left_for_the_ownership_check_to_refuse() {
    let helper = FakeHelper::exiting(Some(6));
    create_after_refusal_with(&own_folder(), denied(), Some(own_folder()), &helper)
        .expect("checked by the caller");
    assert_eq!(helper.runs.get(), 1);
}

#[test]
fn a_missing_or_failing_helper_keeps_the_original_refusal() {
    for exit_code in [None, Some(3), Some(4), Some(5), Some(7), Some(8), Some(10)] {
        let helper = FakeHelper::exiting(exit_code);
        let error = create_after_refusal_with(&own_folder(), denied(), Some(own_folder()), &helper)
            .expect_err("unavailable");
        assert!(
            format!("{error:#}").contains("log folder helper"),
            "{error:#}"
        );
        let source = error.downcast_ref::<io::Error>().expect("io error kept");
        assert_eq!(source.kind(), io::ErrorKind::PermissionDenied);
    }
}

#[test]
fn the_helper_runs_only_for_a_permission_refusal() {
    let helper = FakeHelper::exiting(Some(0));
    for kind in [
        io::ErrorKind::NotFound,
        io::ErrorKind::Other,
        io::ErrorKind::InvalidInput,
    ] {
        let error = create_after_refusal_with(
            &own_folder(),
            io::Error::from(kind),
            Some(own_folder()),
            &helper,
        )
        .expect_err("not a permission refusal");
        assert!(!format!("{error:#}").contains("log folder helper"));
    }
    assert_eq!(helper.runs.get(), 0);
}

#[test]
fn the_helper_runs_only_for_this_accounts_folder_in_the_fixed_machine_folder() {
    let helper = FakeHelper::exiting(Some(0));
    for elsewhere in [
        Some(PathBuf::from("/machine-logs/1001")),
        Some(PathBuf::from("/test-home/machine-logs/1000")),
        None,
    ] {
        create_after_refusal_with(&own_folder(), denied(), elsewhere, &helper)
            .expect_err("another folder");
    }
    assert_eq!(helper.runs.get(), 0);
}

#[test]
fn the_own_machine_folder_is_the_fixed_folder_and_the_account_id() {
    let expected = crate::layout::machine_logs_dir()
        .expect("machine logs")
        .join(crate::layout::account_id().expect("account"));
    assert_eq!(own_machine_folder(), Some(expected));
}

#[test]
fn an_absent_helper_is_unavailable() {
    if Path::new(LOG_FOLDER_HELPER).exists() {
        return;
    }
    assert_eq!(
        helper_result(InstalledHelper.run()),
        HelperResult::Unavailable
    );
}
