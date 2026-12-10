use std::collections::HashMap;

use serde_json::{Value, json};

use crate::assets::Assets;
use crate::assets::tests::png;
use crate::error::{OfficeError, Result};
use crate::package::Package;
use crate::{Format, ReadOptions, Written, create, read_view, xml};

struct Files(HashMap<String, Vec<u8>>);

impl Assets for Files {
    fn load(&self, reference: &str) -> Result<Vec<u8>> {
        self.0
            .get(reference)
            .cloned()
            .ok_or_else(|| OfficeError::Invalid(format!("no file {reference}")))
    }
}

fn files() -> Files {
    Files(HashMap::from([(String::from("org.png"), png(800, 400))]))
}

fn build(spec: Value) -> Written {
    create(Format::Docx, &spec, &files()).unwrap_or_else(|error| panic!("{error}"))
}

fn part(written: &Written, name: &str) -> String {
    let package = Package::open(&written.bytes).unwrap();
    String::from_utf8(package.part(name).unwrap_or_default().to_vec()).unwrap()
}

fn view(written: &Written) -> String {
    read_view(Format::Docx, &written.bytes, &ReadOptions::default()).unwrap()
}

#[test]
fn every_xml_part_is_well_formed_and_registered() {
    let written = build(
        json!({ "format": "docx", "header": "Internal", "footer": { "right": "Page {page} of {pages}" },
        "content": ["# A\n\nText[^1]\n\n[^1]: Note.", { "type": "image", "path": "org.png", "alt": "Org" },
                    { "type": "chart", "chart": { "type": "line", "categories": ["a", "b"], "series": [{ "values": [1, 2] }] } }] }),
    );
    let package = Package::open(&written.bytes).unwrap();
    let types = part(&written, "[Content_Types].xml");
    for name in package.names() {
        if name.ends_with(".xml") || name.ends_with(".rels") {
            let text = String::from_utf8(package.part(name).unwrap().to_vec()).unwrap();
            xml::parse(&text).unwrap_or_else(|error| panic!("{name}: {error}"));
            if name.ends_with(".xml") && name != "[Content_Types].xml" {
                assert!(
                    types.contains(&format!("/{name}")),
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
fn the_first_spec_shape_still_writes_headings_paragraphs_and_tables() {
    let written = build(json!({ "format": "docx", "paragraphs": [
        { "type": "heading", "level": 1, "text": "Title" },
        { "type": "paragraph", "text": "Hello <World> & \"friends\"" },
        { "type": "table", "rows": [["a", "b"], ["c", "d"]] }
    ] }));
    let document = part(&written, "word/document.xml");
    assert!(document.contains(r#"<w:pStyle w:val="Heading1"/>"#));
    assert!(document.contains("Hello &lt;World&gt; &amp; &quot;friends&quot;"));
    assert!(document.contains("<w:tbl>"));
    let out = view(&written);
    assert!(out.contains("[Heading1] Title"), "{out}");
    assert!(
        out.contains("| a | b |") && out.contains("| c | d |"),
        "{out}"
    );
}

#[test]
fn markdown_lists_links_and_emphasis_become_word_markup() {
    let written = build(json!({ "format": "docx", "content": [
        "Intro with **bold** and [a link](https://example.com).\n\n1. first\n2. second\n   - inner\n\n- [x] done"
    ] }));
    let document = part(&written, "word/document.xml");
    assert!(document.contains("<w:b/>"));
    assert!(document.contains(r#"<w:hyperlink r:id="#));
    assert!(
        part(&written, "word/_rels/document.xml.rels")
            .contains(r#"Target="https://example.com" TargetMode="External""#)
    );
    let numbering = part(&written, "word/numbering.xml");
    assert!(
        numbering.contains(r#"<w:startOverride w:val="1"/>"#),
        "{numbering}"
    );
    assert!(document.contains(r#"<w:ilvl w:val="1"/>"#));
    assert!(document.contains("\u{2612}"));
}

#[test]
fn footnotes_headers_and_footers_are_written() {
    let written = build(
        json!({ "format": "docx", "header": { "left": "Internal", "right": "{title}" },
        "properties": { "title": "Risk review" }, "footer": { "right": "Page {page} of {pages}" },
        "content": ["Fact.[^src]\n\n[^src]: Group risk data."] }),
    );
    assert!(part(&written, "word/footnotes.xml").contains("Group risk data."));
    assert!(part(&written, "word/document.xml").contains(r#"<w:footnoteReference w:id="1"/>"#));
    let header = part(&written, "word/header1.xml");
    assert!(
        header.contains("Internal") && header.contains("Risk review"),
        "{header}"
    );
    let footer = part(&written, "word/footer1.xml");
    assert!(
        footer.contains(" PAGE ") && footer.contains(" NUMPAGES "),
        "{footer}"
    );
    let out = view(&written);
    assert!(out.contains("fn1  Group risk data."), "{out}");
}

#[test]
fn cover_and_contents_list_the_headings() {
    let written = build(
        json!({ "format": "docx", "cover": { "title": "Annual review", "subtitle": "FY26", "date": "7 December 2026" },
        "toc": true, "content": ["# One\n\n## One point one\n\n# Two"] }),
    );
    let document = part(&written, "word/document.xml");
    assert!(document.contains(r#"<w:pStyle w:val="Title"/>"#));
    assert!(
        document.contains(" TOC \\o &quot;1-3&quot;") || document.contains(r#" TOC \o "1-3""#),
        "{document}"
    );
    assert!(document.contains(r#"w:anchor="_Toc000002""#));
    assert!(document.contains("<w:titlePg/>"));
    let core = part(&written, "docProps/core.xml");
    assert!(core.contains("Annual review"), "{core}");
}

#[test]
fn images_are_embedded_and_sized_to_the_page() {
    let written = build(json!({ "format": "docx", "content": [
        { "type": "image", "path": "org.png", "alt": "Org chart", "width": "50%", "caption": "Our teams" },
        "![](org.png)"
    ] }));
    let package = Package::open(&written.bytes).unwrap();
    assert_eq!(
        package
            .names()
            .filter(|name| name.starts_with("word/media/"))
            .count(),
        1
    );
    let document = part(&written, "word/document.xml");
    assert!(document.contains(r#"descr="Org chart""#));
    assert!(document.contains("Figure 1. Our teams"));
    let text: Vec<String> = written.findings.iter().map(ToString::to_string).collect();
    assert!(text.iter().any(|f| f.contains("alt text")), "{text:?}");
}

#[test]
fn charts_become_native_chart_parts_with_their_data() {
    let written = build(json!({ "format": "docx", "content": [
        { "type": "chart", "chart": { "type": "column", "title": "Revenue", "categories": ["Q1", "Q2"], "series": [{ "name": "Rev", "values": [10, 12] }] }, "caption": "Revenue by quarter" }
    ] }));
    assert!(part(&written, "word/charts/chart1.xml").contains("<c:barChart>"));
    assert!(
        part(&written, "word/charts/_rels/chart1.xml.rels")
            .contains("../embeddings/Microsoft_Excel_Worksheet1.xlsx")
    );
    let package = Package::open(&written.bytes).unwrap();
    let embedded = package
        .part("word/embeddings/Microsoft_Excel_Worksheet1.xlsx")
        .unwrap();
    let data = read_view(Format::Xlsx, embedded, &ReadOptions::default()).unwrap();
    assert!(data.contains("B2 10"), "{data}");
}

#[test]
fn page_size_orientation_and_margins_reach_the_section() {
    let written = build(
        json!({ "format": "docx", "page": { "size": "Letter", "orientation": "landscape", "margins": 20 }, "content": ["x"] }),
    );
    let document = part(&written, "word/document.xml");
    assert!(
        document.contains(r#"<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/>"#),
        "{document}"
    );
    assert!(document.contains(r#"w:top="1134""#), "{document}");
}

#[test]
fn unsafe_links_are_refused() {
    let error = create(
        Format::Docx,
        &json!({ "format": "docx", "content": ["[x](javascript:alert(1))"] }),
        &files(),
    )
    .unwrap_err()
    .to_string();
    assert!(error.contains("javascript:"), "{error}");
}

#[test]
fn structure_problems_come_back_as_findings() {
    let written =
        build(json!({ "format": "docx", "content": ["# Top\n\n### Skipped\n\nSee[^missing]."] }));
    let text: Vec<String> = written.findings.iter().map(ToString::to_string).collect();
    assert!(
        text.iter()
            .any(|f| f.contains("jumps from level 1 to level 3")),
        "{text:?}"
    );
    assert!(text.iter().any(|f| f.contains("[^missing]")), "{text:?}");
}

#[test]
fn missing_images_fail_the_whole_write() {
    let error = create(Format::Docx, &json!({ "format": "docx", "content": [{ "type": "image", "path": "nope.png", "alt": "x" }] }), &files())
        .unwrap_err()
        .to_string();
    assert!(error.contains("nope.png"), "{error}");
}
