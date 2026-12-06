const RELEASE_REFUSAL: &str = "the test-clock feature lets a file move the engine clock and must never be built with a release profile, whatever debug assertions are set to";

pub fn refusal(test_clock_feature: bool, profile: Option<&str>) -> Option<&'static str> {
    (test_clock_feature && profile == Some("release")).then_some(RELEASE_REFUSAL)
}
