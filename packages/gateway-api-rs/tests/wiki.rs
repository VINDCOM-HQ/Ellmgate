use ellmgate_gateway_api::wiki::{
    MemoryDestination, SessionMemoryConsentView, SetSessionMemoryConsentRequest, WikiSectionList,
};

#[test]
fn a_consent_body_refuses_browser_supplied_identity() {
    for forged in [
        serde_json::json!({ "memoryAllowed": true, "tenantId": "forged" }),
        serde_json::json!({ "memoryAllowed": true, "subjectId": "forged" }),
        serde_json::json!({ "memory_allowed": true }),
    ] {
        assert!(serde_json::from_value::<SetSessionMemoryConsentRequest>(forged).is_err());
    }
    let body: SetSessionMemoryConsentRequest =
        serde_json::from_value(serde_json::json!({ "memoryAllowed": true }))
            .unwrap_or_else(|error| panic!("{error}"));
    assert!(body.memory_allowed);
    assert!(body.destination_department_id.is_none());
}

#[test]
fn the_consent_view_omits_an_unset_destination() {
    let view = SessionMemoryConsentView {
        memory_allowed: true,
        destination: Some(MemoryDestination::Department),
        destination_department_id: Some("finance".into()),
        ..SessionMemoryConsentView::default()
    };
    let value = serde_json::to_value(&view).unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(
        value,
        serde_json::json!({
            "memoryAllowed": true,
            "destination": "department",
            "destinationDepartmentId": "finance",
            "eligibleDepartments": [],
            "eligibleTeams": [],
            "eligibleProjects": []
        })
    );
}

#[test]
fn the_section_list_is_strict_because_the_gateway_decodes_the_courier_reply_with_it() {
    let list: WikiSectionList =
        serde_json::from_value(serde_json::json!({ "data": [], "nextCursor": null }))
            .unwrap_or_else(|error| panic!("{error}"));
    assert!(list.data.is_empty());
    assert!(
        serde_json::from_value::<WikiSectionList>(serde_json::json!({ "data": [], "total": 0 }))
            .is_err()
    );
}

#[test]
fn a_retrieval_query_refuses_caller_supplied_scope_and_the_reply_uses_closed_values() {
    use ellmgate_gateway_api::wiki::{
        WikiClassification, WikiMaturity, WikiRetrieval, WikiRetrievalQuery,
    };
    for forged in [
        serde_json::json!({ "query": "q", "clearance": "restricted" }),
        serde_json::json!({ "query": "q", "subjectId": "forged" }),
        serde_json::json!({ "limit": 3 }),
    ] {
        assert!(serde_json::from_value::<WikiRetrievalQuery>(forged).is_err());
    }
    let reply: WikiRetrieval = serde_json::from_value(serde_json::json!({
        "text": "",
        "sections": [{
            "sectionKey": "k",
            "heading": "h",
            "classification": "confidential",
            "maturity": "canonical"
        }]
    }))
    .unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(
        reply.sections[0].classification,
        WikiClassification::Confidential
    );
    assert_eq!(reply.sections[0].maturity, WikiMaturity::Canonical);
    assert!(
        serde_json::from_value::<WikiRetrieval>(serde_json::json!({
            "text": "",
            "sections": [{ "sectionKey": "k", "heading": "h", "classification": "secret", "maturity": "canonical" }]
        }))
        .is_err()
    );
}
