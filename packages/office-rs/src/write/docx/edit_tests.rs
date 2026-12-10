use std::collections::HashMap;

use serde_json::{Value, json};

use crate::assets::Assets;
use crate::assets::tests::png;
use crate::error::{OfficeError, Result};
use crate::package::Package;
use crate::testkit::{docx, docx_with};
use crate::{Format, NoAssets, ReadOptions, Written, create, edit, read_view};

struct Files(HashMap<String, Vec<u8>>);

impl Assets for Files {
    fn load(&self, reference: &str) -> Result<Vec<u8>> {
        self.0
            .get(reference)
            .cloned()
            .ok_or_else(|| OfficeError::Invalid(format!("no file {reference}")))
    }
}

fn base() -> Vec<u8> {
    create(
        Format::Docx,
        &json!({ "format": "docx", "content": [
            "# Summary\n\nExposure fell **4%** in Q3.\n\n- first\n- second\n\nClosing line."
        ] }),
        &NoAssets,
    )
    .unwrap()
    .bytes
}

fn apply(bytes: &[u8], operations: Value) -> Result<Written> {
    edit(
        Format::Docx,
        bytes,
        &json!({ "format": "docx", "mode": "edit", "operations": operations }),
        &Files(HashMap::from([(String::from("chart.png"), png(400, 200))])),
    )
}

fn view(bytes: &[u8]) -> String {
    read_view(Format::Docx, bytes, &ReadOptions::default()).unwrap()
}

fn part(bytes: &[u8], name: &str) -> String {
    String::from_utf8(
        Package::open(bytes)
            .unwrap()
            .part(name)
            .unwrap_or_default()
            .to_vec(),
    )
    .unwrap()
}

#[test]
fn replace_text_crosses_run_boundaries_and_keeps_the_first_runs_formatting() {
    let bytes = docx(
        r#"<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Hel</w:t></w:r><w:r><w:t xml:space="preserve">lo World</w:t></w:r></w:p><w:p><w:r><w:t>hello again</w:t></w:r></w:p>"#,
    );
    let written = apply(
        &bytes,
        json!([{ "type": "replaceText", "find": "Hello", "replace": "Goodbye" }]),
    )
    .unwrap();
    let out = view(&written.bytes);
    assert!(out.contains("b1  [Normal] Goodbye World"), "{out}");
    assert!(out.contains("b2  [Normal] hello again"), "{out}");
    assert!(part(&written.bytes, "word/document.xml").contains("<w:b/></w:rPr><w:t>Goodbye</w:t>"));
    assert!(
        written.summary.contains("1 replacement"),
        "{}",
        written.summary
    );
}

#[test]
fn replace_text_can_ignore_case_and_stop_after_the_first() {
    let bytes = docx(r#"<w:p><w:r><w:t>Risk and RISK and risk</w:t></w:r></w:p>"#);
    let every = apply(&bytes, json!([{ "type": "replaceText", "find": "risk", "replace": "Exposure", "matchCase": false }])).unwrap();
    assert!(view(&every.bytes).contains("Exposure and Exposure and Exposure"));
    let first = apply(&bytes, json!([{ "type": "replaceText", "find": "risk", "replace": "X", "matchCase": false, "all": false }])).unwrap();
    assert!(view(&first.bytes).contains("X and RISK and risk"));
}

#[test]
fn text_that_is_not_found_is_an_error_unless_optional() {
    let bytes = base();
    let error = apply(
        &bytes,
        json!([{ "type": "replaceText", "find": "Nowhere", "replace": "x" }]),
    )
    .unwrap_err()
    .to_string();
    assert!(error.contains("Nowhere"), "{error}");
    assert!(
        apply(
            &bytes,
            json!([{ "type": "replaceText", "find": "Nowhere", "replace": "x", "optional": true }])
        )
        .is_ok()
    );
}

#[test]
fn blocks_are_inserted_replaced_and_deleted_by_locator() {
    let bytes = base();
    let before = view(&bytes);
    assert!(
        before.contains("b2  [Normal] Exposure fell 4% in Q3."),
        "{before}"
    );
    let written = apply(&bytes, json!([
        { "type": "insert", "after": "b2", "content": ["## Detail\n\n1. one\n2. two"] },
        { "type": "replace", "target": "b5", "content": [{ "type": "callout", "tone": "warning", "text": "Updated close" }] },
        { "type": "delete", "target": "b1" },
        { "type": "insert", "at": "start", "content": [{ "type": "paragraph", "text": "Prepared for the board", "style": "lead" }] }
    ])).unwrap();
    let out = view(&written.bytes);
    let order: Vec<&str> = out.lines().filter(|line| line.starts_with('b')).collect();
    assert!(order[0].contains("Prepared for the board"), "{out}");
    assert!(order[1].contains("Exposure fell"), "{out}");
    assert!(order[2].contains("[Heading2] Detail"), "{out}");
    assert!(
        order[3].contains("one") && order[4].contains("two"),
        "{out}"
    );
    assert!(
        order[5].contains("first") && order[6].contains("second"),
        "{out}"
    );
    assert!(out.contains("Updated close"), "{out}");
    assert!(!out.contains("Closing line"), "{out}");
    assert!(!out.contains("[Heading1] Summary"), "{out}");
}

#[test]
fn inserted_lists_and_styles_merge_into_the_existing_parts() {
    let bytes = base();
    let written = apply(
        &bytes,
        json!([{ "type": "insert", "at": "end", "content": [
        "1. alpha\n2. beta", { "type": "quote", "text": "Quoted" }
    ] }]),
    )
    .unwrap();
    let numbering = part(&written.bytes, "word/numbering.xml");
    assert_eq!(numbering.matches("<w:num ").count(), 2, "{numbering}");
    let styles = part(&written.bytes, "word/styles.xml");
    assert_eq!(styles.matches(r#"w:styleId="Quote""#).count(), 1);
    assert_eq!(styles.matches(r#"w:styleId="Normal""#).count(), 1);
}

#[test]
fn images_added_by_an_edit_get_fresh_part_names() {
    let bytes = apply(&base(), json!([{ "type": "insert", "at": "end", "content": [{ "type": "image", "path": "chart.png", "alt": "One" }] }])).unwrap().bytes;
    let twice = apply(&bytes, json!([{ "type": "insert", "at": "end", "content": [{ "type": "image", "path": "chart.png", "alt": "Two" }] }])).unwrap();
    let package = Package::open(&twice.bytes).unwrap();
    let media: Vec<&str> = package
        .names()
        .filter(|name| name.starts_with("word/media/"))
        .collect();
    assert_eq!(media.len(), 2, "{media:?}");
    let types = part(&twice.bytes, "[Content_Types].xml");
    assert!(types.contains(r#"Extension="png""#));
    let rels = part(&twice.bytes, "word/_rels/document.xml.rels");
    let ids: Vec<&str> = rels
        .match_indices("Id=\"")
        .map(|(at, _)| &rels[at + 4..at + 14])
        .collect();
    let mut unique = ids.clone();
    unique.sort_unstable();
    unique.dedup();
    assert_eq!(ids.len(), unique.len(), "{rels}");
}

#[test]
fn untouched_parts_are_kept_byte_for_byte() {
    let bytes = docx_with(
        r#"<w:p><w:r><w:t>Keep me</w:t></w:r></w:p>"#,
        &[("customXml/item1.xml", "<data a='1'><!-- keep --></data>")],
    );
    let written = apply(
        &bytes,
        json!([{ "type": "replaceText", "find": "Keep", "replace": "Kept" }]),
    )
    .unwrap();
    assert_eq!(
        part(&written.bytes, "customXml/item1.xml"),
        "<data a='1'><!-- keep --></data>"
    );
}

#[test]
fn bad_locators_and_conflicting_operations_are_refused() {
    let bytes = base();
    let error = apply(&bytes, json!([{ "type": "delete", "target": "b99" }]))
        .unwrap_err()
        .to_string();
    assert!(error.contains("b99") && error.contains("blocks"), "{error}");
    let error = apply(&bytes, json!([{ "type": "delete", "target": "b2" }, { "type": "replace", "target": "b1-b3", "content": ["x"] }])).unwrap_err().to_string();
    assert!(error.contains("b2"), "{error}");
    let error = apply(&bytes, json!([{ "type": "shuffle" }]))
        .unwrap_err()
        .to_string();
    assert!(error.contains("shuffle"), "{error}");
}

#[test]
fn macro_enabled_content_is_not_edited() {
    let bytes = docx_with("<w:p/>", &[("word/vbaProject.bin", "binary")]);
    let error = apply(&bytes, json!([{ "type": "delete", "target": "b1" }]))
        .unwrap_err()
        .to_string();
    assert!(error.contains("macro"), "{error}");
}

#[test]
fn the_first_edit_shape_still_appends_paragraphs() {
    let written = apply(&base(), json!([{ "type": "appendParagraphs", "paragraphs": [{ "type": "heading", "level": 2, "text": "Appended" }] }])).unwrap();
    assert!(view(&written.bytes).contains("[Heading2] Appended"));
}

#[test]
fn properties_can_be_set() {
    let written = apply(
        &base(),
        json!([{ "type": "setProperties", "title": "New title", "author": "Risk" }]),
    )
    .unwrap();
    let core = part(&written.bytes, "docProps/core.xml");
    assert!(core.contains("<dc:title>New title</dc:title>"), "{core}");
    assert!(core.contains("<dc:creator>Risk</dc:creator>"), "{core}");
}
