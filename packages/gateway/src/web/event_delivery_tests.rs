use super::*;

#[test]
fn success_statuses_are_not_failures() {
    assert_eq!(EventPostFailure::from_status(200), None);
    assert_eq!(EventPostFailure::from_status(202), None);
}

#[test]
fn an_invalid_batch_is_told_apart_from_a_bad_service_token_or_a_missing_endpoint() {
    assert_eq!(
        EventPostFailure::from_status(400),
        Some(EventPostFailure::InvalidBatch)
    );
    assert_eq!(
        EventPostFailure::from_status(422),
        Some(EventPostFailure::InvalidBatch)
    );
    assert_eq!(
        EventPostFailure::from_status(401),
        Some(EventPostFailure::NotAuthorised)
    );
    assert_eq!(
        EventPostFailure::from_status(403),
        Some(EventPostFailure::NotAuthorised)
    );
    assert_eq!(
        EventPostFailure::from_status(404),
        Some(EventPostFailure::EndpointMissing)
    );
    assert_eq!(
        EventPostFailure::from_status(500),
        Some(EventPostFailure::ConsoleError)
    );
    assert_eq!(
        EventPostFailure::from_status(503),
        Some(EventPostFailure::ConsoleError)
    );
}

#[test]
fn each_failure_is_described_differently() {
    let descriptions = [
        EventPostFailure::InvalidBatch,
        EventPostFailure::NotAuthorised,
        EventPostFailure::EndpointMissing,
        EventPostFailure::ConsoleError,
    ]
    .map(EventPostFailure::description);
    let unique: std::collections::HashSet<_> = descriptions.iter().collect();
    assert_eq!(unique.len(), descriptions.len());
    assert!(
        !EventPostFailure::NotAuthorised
            .description()
            .contains("invalid")
    );
}
