pub const REQUIRE_INSECURE_TEST_STORAGE_ENV: &str = "ELLMGATE_REQUIRE_INSECURE_TEST_STORAGE";

#[cfg(feature = "insecure-test-storage")]
fn insecure_test_storage_enabled() -> bool {
    ellmgate_local_storage::insecure_test_storage_active()
}

#[cfg(not(feature = "insecure-test-storage"))]
fn insecure_test_storage_enabled() -> bool {
    false
}

fn requirement_error(required: bool, active: bool) -> Option<&'static str> {
    (required && !active).then_some(
        "ELLMGATE_REQUIRE_INSECURE_TEST_STORAGE is set but this engine build has no active insecure test storage; refusing to open the real OS keystore",
    )
}

pub fn ensure_required_test_storage() -> anyhow::Result<()> {
    let required = std::env::var_os(REQUIRE_INSECURE_TEST_STORAGE_ENV).is_some();
    match requirement_error(required, insecure_test_storage_enabled()) {
        Some(error) => anyhow::bail!(error),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_when_test_storage_is_required_but_inactive() {
        assert!(requirement_error(true, false).is_some());
    }

    #[test]
    fn allows_required_and_active_test_storage() {
        assert!(requirement_error(true, true).is_none());
    }

    #[test]
    fn allows_normal_starts_that_do_not_ask_for_test_storage() {
        assert!(requirement_error(false, false).is_none());
        assert!(requirement_error(false, true).is_none());
    }
}
