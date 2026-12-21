use super::*;
use serde_json::json;

#[test]
fn gateway_modalities_update_only_the_models_already_offered() {
    let local = json!({
        "id": "test-provider",
        "models": {
            "text": {"id": "text", "capabilities": {"attachment": true, "input": {"image": true}}},
            "multimodal": {"id": "multimodal"},
            "local": {"id": "local", "capabilities": {"attachment": true, "input": {"image": true}}}
        }
    });
    let model = |id, modalities| {
        json!({
            "id": id,
            "name": id,
            "limit": {"context": 100, "output": 10},
            "inputModalities": modalities
        })
    };
    let gateway: ChatProvider = serde_json::from_value(json!({
        "id": "test-provider",
        "name": "Test provider",
        "defaultModelId": "text",
        "models": {
            "text": model("text", json!(["text"])),
            "multimodal": model("multimodal", json!(["text", "image", "pdf"])),
            "local": model("local", Value::Null),
            "unoffered": model("unoffered", json!(["text", "image"]))
        }
    }))
    .unwrap();

    let mut providers = [provider_info(&local, &BTreeMap::new())];
    apply_gateway_inputs(&mut providers, &[gateway]);
    let models = &providers[0].models;
    let capabilities = |id| {
        &models
            .iter()
            .find(|model| model.id == id)
            .unwrap()
            .capabilities
    };
    assert_eq!(models.len(), 3);
    assert!(!capabilities("text").attachments);
    assert!(!capabilities("text").input.image);
    assert!(capabilities("multimodal").attachments);
    assert!(capabilities("multimodal").input.image);
    assert!(capabilities("multimodal").input.pdf);
    assert!(capabilities("local").input.image);
}
