pub const TEST_CLOCK_RELEASE_REFUSAL: &str = "the test-clock feature lets a caller move the gateway's clock and must never be built with a release profile, whatever debug assertions are set to";

pub fn test_clock_refusal(feature_on: bool, profile: Option<&str>) -> Option<&'static str> {
    (feature_on && profile != Some("debug")).then_some(TEST_CLOCK_RELEASE_REFUSAL)
}
