pub(crate) fn engine_is_elevated() -> bool {
    test_assumption()
        .or_else(development_assumption)
        .unwrap_or_else(engine_token_is_elevated)
}

pub(crate) fn engine_token_is_elevated() -> bool {
    ellmgate_local_storage::machine_trust::is_elevated().unwrap_or(false)
}

#[cfg(debug_assertions)]
fn development_assumption() -> Option<bool> {
    crate::config::development_env("ELLMGATE_TEST_ASSUME_ADMINISTRATOR").map(|value| value == "1")
}

#[cfg(not(debug_assertions))]
fn development_assumption() -> Option<bool> {
    None
}

#[cfg(not(test))]
fn test_assumption() -> Option<bool> {
    None
}

#[cfg(test)]
thread_local! {
    static ASSUMED: std::cell::Cell<Option<bool>> = const { std::cell::Cell::new(None) };
}

#[cfg(test)]
fn test_assumption() -> Option<bool> {
    ASSUMED.with(std::cell::Cell::get)
}

#[cfg(test)]
pub(crate) struct AssumedCaller {
    previous: Option<bool>,
}

#[cfg(test)]
impl AssumedCaller {
    pub(crate) fn administrator() -> Self {
        Self::assume(true)
    }

    pub(crate) fn standard_user() -> Self {
        Self::assume(false)
    }

    fn assume(administrator: bool) -> Self {
        let previous = ASSUMED.with(|cell| cell.replace(Some(administrator)));
        Self { previous }
    }
}

#[cfg(test)]
impl Drop for AssumedCaller {
    fn drop(&mut self) {
        let previous = self.previous;
        ASSUMED.with(|cell| cell.set(previous));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_assumed_elevation_is_scoped_to_its_guard() {
        {
            let _caller = AssumedCaller::standard_user();
            assert!(!engine_is_elevated());
            {
                let _inner = AssumedCaller::administrator();
                assert!(engine_is_elevated());
            }
            assert!(!engine_is_elevated());
        }
        assert_eq!(test_assumption(), None);
    }

    #[test]
    fn without_an_assumption_the_engine_token_decides() {
        if development_assumption().is_none() {
            assert_eq!(engine_is_elevated(), engine_token_is_elevated());
        }
    }

    #[cfg(not(debug_assertions))]
    #[test]
    fn a_release_build_never_takes_elevation_from_the_environment() {
        assert_eq!(development_assumption(), None);
    }
}
