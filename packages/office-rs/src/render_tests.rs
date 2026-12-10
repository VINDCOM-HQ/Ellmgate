use std::collections::HashMap;

use serde_json::json;

use super::render_input;
use crate::assets::Assets;
use crate::assets::tests::png;
use crate::error::{OfficeError, Result};

struct Files(HashMap<String, Vec<u8>>);

impl Assets for Files {
    fn load(&self, reference: &str) -> Result<Vec<u8>> {
        self.0
            .get(reference)
            .cloned()
            .ok_or_else(|| OfficeError::Invalid(format!("no file {reference}")))
    }
}

#[test]
fn a_flow_document_becomes_render_data_with_images_by_id() {
    let files = Files(HashMap::from([(String::from("a.png"), png(40, 20))]));
    let input = render_input(
        &json!({ "format": "pdf", "theme": "modern", "page": { "size": "Letter" },
            "properties": { "title": "Review" },
            "header": "Internal", "footer": { "right": "Page {page} of {pages}" },
            "toc": true,
            "content": ["# One\n\nText with **bold** and a [link](https://example.com).[^n]\n\n[^n]: Note.",
                { "type": "image", "path": "a.png", "alt": "A" },
                { "type": "chart", "chart": { "type": "pie", "categories": ["x", "y"], "series": [{ "name": "S", "values": [1, 3] }] } }] }),
        &files,
    )
    .unwrap();
    let data = &input.data;
    assert_eq!(data["kind"], "flow");
    assert_eq!(data["theme"]["body_font"], "Arial");
    assert_eq!(data["page"]["width_mm"], 215.9);
    assert_eq!(data["toc"], 3);
    assert_eq!(data["blocks"][0]["t"], "heading");
    assert_eq!(data["blocks"][1]["runs"][1]["b"], true);
    assert_eq!(data["blocks"][1]["runs"][3]["link"], "https://example.com");
    assert_eq!(data["footnotes"]["n"][0]["text"], "Note.");
    assert_eq!(data["blocks"][2]["id"], "img1.png");
    assert_eq!(data["blocks"][3]["chart"]["kind"], "pie");
    assert_eq!(
        data["footer"]["right"],
        json!([{ "t": "text", "v": "Page " }, { "t": "page" }, { "t": "text", "v": " of " }, { "t": "pages" }])
    );
    assert_eq!(input.images.len(), 1);
    assert_eq!(input.images[0].0, "img1.png");
}

#[test]
fn unsafe_links_are_dropped_to_plain_text() {
    let input = render_input(
        &json!({ "format": "pdf", "content": ["[x](javascript:alert(1)) and [y](file:///c:/z)"] }),
        &Files(HashMap::new()),
    )
    .unwrap();
    let runs = input.data["blocks"][0]["runs"].as_array().unwrap();
    assert!(runs.iter().all(|run| run.get("link").is_none()), "{runs:?}");
}
