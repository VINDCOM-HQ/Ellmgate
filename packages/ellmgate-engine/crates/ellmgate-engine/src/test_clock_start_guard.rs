pub const REQUIRE_TEST_CLOCK_ENV: &str = "ELLMGATE_REQUIRE_TEST_CLOCK";

const NOT_BUILT_WITH_TEST_CLOCK: &str = "ELLMGATE_REQUIRE_TEST_CLOCK is set but this engine was built without the test-clock feature; refusing to start on the system clock alone";
const NO_OFFSET_FILE: &str = "ELLMGATE_REQUIRE_TEST_CLOCK is set but ELLMGATE_TEST_CLOCK_OFFSET_FILE is not; refusing to start without a test clock offset file";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct TestClockState {
    built: bool,
    offset_file_set: bool,
}

#[cfg(feature = "test-clock")]
fn current_state() -> TestClockState {
    TestClockState {
        built: true,
        offset_file_set: std::env::var_os(crate::clock::test_offset::OFFSET_FILE_ENV)
            .is_some_and(|value| !value.is_empty()),
    }
}

#[cfg(not(feature = "test-clock"))]
fn current_state() -> TestClockState {
    TestClockState {
        built: false,
        offset_file_set: false,
    }
}

fn requirement_error(required: bool, state: TestClockState) -> Option<&'static str> {
    if !required {
        return None;
    }
    if !state.built {
        return Some(NOT_BUILT_WITH_TEST_CLOCK);
    }
    (!state.offset_file_set).then_some(NO_OFFSET_FILE)
}

pub fn ensure_required_test_clock() -> anyhow::Result<()> {
    let required = std::env::var_os(REQUIRE_TEST_CLOCK_ENV).is_some();
    match requirement_error(required, current_state()) {
        Some(error) => anyhow::bail!(error),
        None => Ok(()),
    }
}

#[cfg(test)]
#[path = "test_clock_start_guard_tests.rs"]
mod tests;
