use std::collections::BTreeMap;

use ellmgate_gateway_api::providers::{
    ChatProvider, ChatProviderModel, ModelInputModality, ModelLimit,
};
use serde_json::json;

use super::*;

fn provider(modalities: Option<Vec<ModelInputModality>>) -> Vec<ChatProvider> {
    let model = ChatProviderModel {
        id: String::from("model-a"),
        name: String::from("Model A"),
        limit: ModelLimit {
            context: 100_000,
            output: 8_000,
        },
        input_modalities: modalities,
    };
    vec![ChatProvider {
        id: String::from("provider-a"),
        name: String::from("Provider A"),
        models: BTreeMap::from([(String::from("model-a"), model)]),
        default_model_id: String::from("model-a"),
        auth_type: None,
    }]
}

#[test]
fn image_support_comes_from_the_console_declared_input_modalities() {
    let accepts = provider(Some(vec![
        ModelInputModality::Text,
        ModelInputModality::Image,
    ]));
    let text_only = provider(Some(vec![ModelInputModality::Text]));
    let undeclared = provider(None);
    assert_eq!(
        image_support(&accepts, "provider-a", "model-a"),
        ImageSupport::Accepts
    );
    assert_eq!(
        image_support(&text_only, "provider-a", "model-a"),
        ImageSupport::Refuses
    );
    assert_eq!(
        image_support(&undeclared, "provider-a", "model-a"),
        ImageSupport::Unknown
    );
    assert_eq!(
        image_support(&accepts, "provider-a", "model-b"),
        ImageSupport::Unknown
    );
    assert_eq!(
        image_support(&accepts, "provider-b", "model-a"),
        ImageSupport::Unknown
    );
}

#[test]
fn previews_are_on_only_when_the_managed_config_turns_them_on() {
    assert!(previews_enabled(
        &json!({ "documents": { "pagePreviewsToModel": true } })
    ));
    assert!(!previews_enabled(
        &json!({ "documents": { "pagePreviewsToModel": false } })
    ));
    assert!(!previews_enabled(&json!({})));
    assert!(!previews_enabled(
        &json!({ "documents": { "pagePreviewsToModel": "true" } })
    ));
}

#[test]
fn only_a_flow_document_created_by_office_write_is_previewed() {
    let docx =
        json!({ "filePath": "out/report.docx", "spec": { "format": "docx", "content": ["# A"] } });
    let pdf = json!({ "filePath": "a.pdf", "spec": { "format": "pdf", "content": ["# A"] } });
    let pages_pdf = json!({ "filePath": "a.pdf", "spec": { "format": "pdf", "pages": [] } });
    let edit = json!({ "filePath": "a.docx", "spec": { "format": "docx", "mode": "edit", "operations": [] } });
    let xlsx = json!({ "filePath": "a.xlsx", "spec": { "format": "xlsx", "content": [] } });
    assert!(preview_spec("office_write", &docx).is_some());
    assert!(preview_spec("office_write", &pdf).is_some());
    assert!(preview_spec("office_write", &pages_pdf).is_none());
    assert!(preview_spec("office_write", &edit).is_none());
    assert!(preview_spec("office_write", &xlsx).is_none());
    assert!(preview_spec("write", &docx).is_none());
    assert_eq!(file_name(&docx), "report.docx");
}

#[test]
fn a_skipped_check_is_told_once_per_session() {
    assert_eq!(
        tell_once("ses_once", SKIPPED_NO_IMAGES),
        Outcome::Note(SKIPPED_NO_IMAGES)
    );
    assert_eq!(tell_once("ses_once", SKIPPED_NO_IMAGES), Outcome::Nothing);
    assert_eq!(
        tell_once("ses_once", SKIPPED_UNKNOWN),
        Outcome::Note(SKIPPED_UNKNOWN)
    );
    assert_eq!(
        tell_once("ses_other", SKIPPED_NO_IMAGES),
        Outcome::Note(SKIPPED_NO_IMAGES)
    );
}

#[test]
fn preview_images_become_png_file_parts_that_are_ignored_once_seen() {
    let parts = image_parts(&[vec![0x89, b'P', b'N', b'G'], vec![1, 2, 3]]);
    assert_eq!(parts.len(), 2);
    assert_eq!(parts[0]["type"], "file");
    assert_eq!(parts[0]["mime"], "image/png");
    assert_eq!(parts[1]["filename"], "page-2.png");
    assert_eq!(parts[0]["url"], "data:image/png;base64,iVBORw==");
    assert!(parts[0].get("ignored").is_none());
    let retired = retired(parts);
    assert!(retired.iter().all(|part| part["ignored"] == true));
}

#[test]
fn the_notes_name_the_file_and_the_pages() {
    let prepared = Prepared {
        file: String::from("report.docx"),
        pages: PageImages {
            images: vec![vec![1], vec![2]],
            total: 7,
        },
    };
    assert_eq!(
        tool_note(&prepared),
        "Page previews of report.docx (pages 1 to 2 of 7) follow for a visual check."
    );
    assert!(message_text(&prepared).starts_with("Page previews of report.docx, pages 1 to 2 of 7"));
}
