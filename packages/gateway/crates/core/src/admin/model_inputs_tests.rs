use super::*;

fn selected() -> ModelInfo {
    ModelInfo {
        provider_id: "fireworks-ai".into(),
        model_id: "accounts/fireworks/models/glm-5p3".into(),
    }
}

fn listed(modalities: Option<Vec<ModelInputModality>>) -> UserModel {
    UserModel {
        provider_id: "fireworks-ai".into(),
        model_id: "accounts/fireworks/models/glm-5p3".into(),
        input_modalities: modalities,
        reasoning: None,
        model_options: None,
    }
}

#[test]
fn a_text_only_model_refuses_images_and_pdfs() {
    let support = ModelInputSupport::for_selected(
        &[listed(Some(vec![ModelInputModality::Text]))],
        &selected(),
    );
    assert!(support.refuses(ModelInputModality::Image));
    assert!(support.refuses(ModelInputModality::Pdf));
    assert!(!support.refuses(ModelInputModality::Text));
}

#[test]
fn an_image_capable_model_accepts_images() {
    let support = ModelInputSupport::for_selected(
        &[listed(Some(vec![
            ModelInputModality::Text,
            ModelInputModality::Image,
        ]))],
        &selected(),
    );
    assert!(!support.refuses(ModelInputModality::Image));
}

#[test]
fn a_model_without_catalogue_modalities_is_unknown_and_refuses_nothing() {
    let support = ModelInputSupport::for_selected(&[listed(None)], &selected());
    assert_eq!(support, ModelInputSupport::Unknown);
    assert!(!support.refuses(ModelInputModality::Image));
    assert!(!support.refuses(ModelInputModality::Pdf));
}

#[test]
fn a_model_missing_from_the_list_is_unknown() {
    let other = UserModel {
        provider_id: "openai".into(),
        model_id: "gpt-5".into(),
        input_modalities: Some(vec![ModelInputModality::Text]),
        reasoning: None,
        model_options: None,
    };
    assert_eq!(
        ModelInputSupport::for_selected(&[other], &selected()),
        ModelInputSupport::Unknown
    );
}

#[test]
fn the_console_wire_reads_with_and_without_modalities() {
    let declared: UserModel = serde_json::from_value(serde_json::json!({
        "providerId": "openai",
        "modelId": "gpt-5",
        "inputModalities": ["text", "image", "pdf"]
    }))
    .expect("declared modalities parse");
    assert_eq!(
        declared.input_modalities,
        Some(vec![
            ModelInputModality::Text,
            ModelInputModality::Image,
            ModelInputModality::Pdf,
        ])
    );
    let bare: UserModel = serde_json::from_value(serde_json::json!({
        "providerId": "openai",
        "modelId": "gpt-5"
    }))
    .expect("bare entry parses");
    assert_eq!(bare.input_modalities, None);
    assert_eq!(
        bare.into_model_info(),
        ModelInfo {
            provider_id: "openai".into(),
            model_id: "gpt-5".into(),
        }
    );
}

#[test]
fn an_unknown_modality_is_refused_by_the_closed_wire() {
    let parsed = serde_json::from_value::<UserModel>(serde_json::json!({
        "providerId": "openai",
        "modelId": "gpt-5",
        "inputModalities": ["smell"]
    }));
    assert!(parsed.is_err());
}

#[test]
fn the_admin_reasoning_flag_is_read_from_the_console_wire() {
    let models: Vec<UserModel> = serde_json::from_value(serde_json::json!([
        { "providerId": "fireworks-ai", "modelId": "accounts/fireworks/models/glm-5p3", "reasoning": true },
        { "providerId": "fireworks-ai", "modelId": "other", "reasoning": false }
    ]))
    .unwrap_or_default();
    assert_eq!(models.len(), 2);
    assert_eq!(
        ModelReasoning::for_selected(&models, &selected()),
        Some(true)
    );
    let other = ModelInfo {
        provider_id: "fireworks-ai".into(),
        model_id: "other".into(),
    };
    assert_eq!(ModelReasoning::for_selected(&models, &other), Some(false));
}

#[test]
fn an_unset_or_unlisted_reasoning_flag_leaves_the_model_id_rule_in_charge() {
    assert_eq!(
        ModelReasoning::for_selected(&[listed(None)], &selected()),
        None
    );
    assert_eq!(ModelReasoning::for_selected(&[], &selected()), None);
}
