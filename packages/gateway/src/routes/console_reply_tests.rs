use ellmgate_gateway_api::catalogue::SkillList;
use ellmgate_gateway_api::personas::SelectablePersona;

use crate::routes::personas::ConsolePersona;

use super::decode;
use crate::error::GatewayError;

#[test]
fn a_console_reply_decodes_into_the_native_dto_and_drops_unlisted_fields() {
    let reply = serde_json::json!([{
        "name": "build",
        "description": null,
        "mode": "primary",
        "hidden": false,
        "enabled": true,
        "permission": { "bash": "ask" },
        "color": null,
        "system_prompt": "internal"
    }]);
    let selectable: Vec<gateway_core::admin::SelectablePersona> = Vec::new();
    assert!(decode::<Vec<ConsolePersona>>(selectable).is_ok());
    let personas: Vec<SelectablePersona> = decode::<Vec<ConsolePersona>>(reply)
        .expect("personas decode")
        .into_iter()
        .map(SelectablePersona::from)
        .collect();
    let wire = serde_json::to_value(crate::routes::house_reply::data(personas).0).expect("encode");
    assert!(!wire.to_string().contains("system_prompt"), "{wire}");
    assert!(wire["data"].is_array(), "{wire}");
    assert_eq!(wire["data"][0]["name"], "build");
}

#[test]
fn a_console_reply_outside_the_contract_is_a_dependency_failure() {
    let reply = serde_json::json!({ "data": [{ "name": 7 }] });
    assert!(matches!(
        decode::<SkillList>(reply),
        Err(GatewayError::AdminConsoleUnavailable)
    ));
}
