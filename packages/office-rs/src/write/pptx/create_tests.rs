use std::collections::HashMap;

use serde_json::{Value, json};

use crate::assets::Assets;
use crate::assets::tests::png;
use crate::error::{OfficeError, Result};
use crate::package::Package;
use crate::{Format, ReadOptions, Written, create, read_view, referenced_files, xml};

struct Files(HashMap<String, Vec<u8>>);

impl Assets for Files {
    fn load(&self, reference: &str) -> Result<Vec<u8>> {
        self.0
            .get(reference)
            .cloned()
            .ok_or_else(|| OfficeError::Invalid(format!("no file {reference}")))
    }
}

fn build(spec: Value) -> Written {
    let files = Files(HashMap::from([
        (String::from("map.png"), png(1600, 900)),
        (String::from("tiny.png"), png(120, 60)),
    ]));
    create(Format::Pptx, &spec, &files).unwrap_or_else(|error| panic!("{error}"))
}

fn view(written: &Written) -> String {
    read_view(Format::Pptx, &written.bytes, &ReadOptions::default()).unwrap()
}

fn part(written: &Written, name: &str) -> String {
    String::from_utf8(
        Package::open(&written.bytes)
            .unwrap()
            .part(name)
            .unwrap_or_default()
            .to_vec(),
    )
    .unwrap()
}

fn deck() -> Value {
    json!({ "format": "pptx", "theme": "professional", "footer": "Board briefing",
        "properties": { "title": "Market outlook", "author": "Strategy" },
        "slides": [
            { "layout": "title", "title": "Market outlook", "subtitle": "Board briefing, December 2026" },
            { "layout": "agenda", "title": "Agenda", "items": ["Context", "Numbers", "Decisions"] },
            { "layout": "content", "title": "Key points", "body": "- Rates held at **4.10%**\n- Credit growth 5.2%\n  - Housing 4.8%", "notes": "Mention the RBA statement" },
            { "layout": "section", "title": "The numbers" },
            { "layout": "chart", "title": "Credit growth", "chart": { "type": "line", "categories": ["Jul", "Aug", "Sep"], "series": [{ "name": "Total", "values": [5.0, 5.1, 5.2] }] }, "body": "Growth steady through Q3" },
            { "layout": "table", "title": "By segment", "table": { "rows": [["Segment", "Growth"], ["Housing", "4.8%"], ["Business", "6.1%"]] } },
            { "layout": "kpis", "title": "At a glance", "kpis": [{ "label": "NIM", "value": "1.92%", "delta": "+3 bp" }, { "label": "CET1", "value": "12.4%" }] },
            { "layout": "twoColumn", "title": "Options", "left": "- Hold\n- Lower", "right": "- Raise" },
            { "layout": "comparison", "title": "Then and now", "leftTitle": "2025", "left": "Tight", "rightTitle": "2026", "right": "Easing" },
            { "layout": "imageRight", "title": "Branch network", "body": "Coverage is national.", "image": { "path": "map.png", "alt": "Map of branches" } },
            { "layout": "fullImage", "title": "Our footprint", "image": { "path": "map.png", "alt": "Map" } },
            { "layout": "quote", "quote": "Stability first.", "attribution": "Chair" },
            { "layout": "closing", "title": "Questions", "subtitle": "strategy@example.com" }
        ] })
}

#[test]
fn every_part_is_well_formed_registered_and_linked() {
    let written = build(deck());
    let package = Package::open(&written.bytes).unwrap();
    let types = part(&written, "[Content_Types].xml");
    for name in package.names() {
        if name.ends_with(".xml") || name.ends_with(".rels") {
            let text = String::from_utf8(package.part(name).unwrap().to_vec()).unwrap();
            xml::parse(&text).unwrap_or_else(|error| panic!("{name}: {error}"));
            if name.ends_with(".xml") && name != "[Content_Types].xml" {
                assert!(
                    types.contains(&format!("/{name}\"")),
                    "{name} missing from content types"
                );
            }
        }
    }
    for rels in package.names().filter(|name| name.ends_with(".rels")) {
        let source = rels
            .replace("_rels/", "")
            .trim_end_matches(".rels")
            .to_string();
        for rel in package.relationships(&source).unwrap() {
            if !rel.external {
                assert!(
                    package.contains(&rel.target),
                    "{rels} points at missing {}",
                    rel.target
                );
            }
        }
    }
}

#[test]
fn slides_follow_the_spec_and_read_back_with_layouts_and_notes() {
    let written = build(deck());
    let out = view(&written);
    assert!(
        out.starts_with("PowerPoint presentation, 13 slides, 16:9"),
        "{out}"
    );
    assert!(out.contains("slide 1  layout \"Title Slide\""), "{out}");
    assert!(
        out.contains("[ctrTitle] \"Title 1\": Market outlook"),
        "{out}"
    );
    assert!(out.contains("• Rates held at 4.10%"), "{out}");
    assert!(out.contains("  • Housing 4.8%"), "{out}");
    assert!(out.contains("s3.notes  Mention the RBA statement"), "{out}");
    assert!(out.contains("[chart: line"), "{out}");
    assert!(out.contains("[table 3×2]"), "{out}");
    assert!(out.contains("[image] \"Picture"), "{out}");
    assert!(written.summary.contains("13 slides"), "{}", written.summary);
}

#[test]
fn charts_are_native_with_embedded_data() {
    let written = build(deck());
    assert!(part(&written, "ppt/charts/chart1.xml").contains("<c:lineChart>"));
    assert!(
        Package::open(&written.bytes)
            .unwrap()
            .contains("ppt/embeddings/Microsoft_Excel_Worksheet1.xlsx")
    );
}

#[test]
fn slide_numbers_and_footer_text_appear_on_content_slides() {
    let written = build(deck());
    let slide = part(&written, "ppt/slides/slide3.xml");
    assert!(slide.contains(r#"type="slidenum""#), "{slide}");
    assert!(slide.contains("Board briefing"), "{slide}");
    assert!(!part(&written, "ppt/slides/slide1.xml").contains(r#"type="slidenum""#));
}

#[test]
fn long_text_is_shrunk_then_reported_when_it_cannot_fit() {
    let long = (1..=30)
        .map(|n| format!("- Point number {n} with enough words to wrap across the slide width"))
        .collect::<Vec<_>>()
        .join("\n");
    let written = build(
        json!({ "format": "pptx", "slides": [{ "layout": "content", "title": "Too much", "body": long }] }),
    );
    let text: Vec<String> = written.findings.iter().map(ToString::to_string).collect();
    assert!(
        text.iter()
            .any(|f| f.contains("slide 1") && f.contains("does not fit")),
        "{text:?}"
    );
    assert!(part(&written, "ppt/slides/slide1.xml").contains(r#"sz="1400""#));
}

#[test]
fn moderate_text_is_shrunk_quietly() {
    let body = (1..=9)
        .map(|n| format!("- Point {n} about the quarterly result"))
        .collect::<Vec<_>>()
        .join("\n");
    let written = build(
        json!({ "format": "pptx", "slides": [{ "layout": "content", "title": "Nine points", "body": body }] }),
    );
    assert!(
        !written
            .findings
            .iter()
            .any(|f| f.message.contains("does not fit")),
        "{:?}",
        written.findings
    );
}

#[test]
fn small_images_and_missing_alt_text_are_reported() {
    let written = build(
        json!({ "format": "pptx", "slides": [{ "layout": "fullImage", "image": { "path": "tiny.png" } }] }),
    );
    let text: Vec<String> = written.findings.iter().map(ToString::to_string).collect();
    assert!(text.iter().any(|f| f.contains("alt text")), "{text:?}");
    assert!(text.iter().any(|f| f.contains("soft")), "{text:?}");
}

#[test]
fn the_first_spec_shape_still_writes_a_deck() {
    let written = build(json!({ "format": "pptx", "slides": [
        { "title": "Greetings", "content": [{ "type": "bullets", "items": ["first", "second"] }, { "type": "text", "text": "plain" }, { "type": "table", "rows": [["a", "b"], ["c", "d"]] }] }
    ] }));
    let out = view(&written);
    assert!(
        out.contains("Greetings") && out.contains("• first") && out.contains("plain"),
        "{out}"
    );
    assert!(out.contains("[table 2×2]"), "{out}");
}

#[test]
fn four_by_three_decks_and_unknown_layouts() {
    let written = build(
        json!({ "format": "pptx", "size": "4:3", "slides": [{ "layout": "content", "title": "x", "body": "y" }] }),
    );
    assert!(view(&written).contains("4:3"));
    let error = create(
        Format::Pptx,
        &json!({ "format": "pptx", "slides": [{ "layout": "spiral" }] }),
        &Files(HashMap::new()),
    )
    .unwrap_err()
    .to_string();
    assert!(
        error.contains("slides[0]") && error.contains("spiral"),
        "{error}"
    );
    let error = create(
        Format::Pptx,
        &json!({ "format": "pptx", "slides": [] }),
        &Files(HashMap::new()),
    )
    .unwrap_err()
    .to_string();
    assert!(error.contains("slide"), "{error}");
}

#[test]
fn image_paths_are_listed_for_permission_checks() {
    assert_eq!(
        referenced_files(Format::Pptx, &deck()),
        vec![String::from("map.png")]
    );
}
