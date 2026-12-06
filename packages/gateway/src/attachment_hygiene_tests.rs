use super::*;

#[test]
fn the_scanner_is_built_as_a_result_for_startup_to_propagate() {
    let built: Result<Arc<dyn AttachmentScanner>, reqwest::Error> = build_scanner();
    assert!(built.is_ok());
}
