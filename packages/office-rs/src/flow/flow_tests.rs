use serde_json::json;

use super::{Align, Block, Run, Tone, parse_document};
use crate::chart::ChartKind;

fn texts(runs: &[Run]) -> String {
    runs.iter().map(|run| run.text.as_str()).collect()
}

#[test]
fn markdown_becomes_headings_paragraphs_lists_and_tables() {
    let doc = parse_document(&json!({ "format": "docx", "content": [
        "# Summary\n\nExposure fell **4%** and *held*. See [the site](https://example.com).\n\n- one\n- two\n  1. nested\n\n| Region | Q3 |\n|:--|--:|\n| APAC | 1,190 |"
    ] })).unwrap();
    let [
        Block::Heading { level: 1, runs },
        Block::Paragraph { runs: body, .. },
        Block::List {
            ordered: false,
            items,
            ..
        },
        Block::Table {
            columns,
            rows,
            has_header: true,
            ..
        },
    ] = doc.blocks.as_slice()
    else {
        panic!("{:#?}", doc.blocks);
    };
    assert_eq!(texts(runs), "Summary");
    assert!(body.iter().any(|run| run.bold && run.text == "4%"));
    assert!(body.iter().any(|run| run.italic && run.text == "held"));
    assert!(
        body.iter()
            .any(|run| run.link.as_deref() == Some("https://example.com"))
    );
    assert_eq!(items.len(), 2);
    assert!(matches!(
        items[1].children.first(),
        Some(Block::List { ordered: true, .. })
    ));
    assert_eq!(texts(&columns[1].header), "Q3");
    assert_eq!(columns[1].align, Some(Align::Right));
    assert_eq!(texts(&rows[0][1]), "1,190");
}

#[test]
fn markdown_footnotes_task_lists_code_and_alerts() {
    let doc = parse_document(&json!({ "format": "docx", "content": [
        "Fact.[^src]\n\n[^src]: Group risk data.\n\n- [x] done\n- [ ] open\n\n```sql\nselect 1;\n```\n\n> [!WARNING]\n> Close the findings.\n\n---"
    ] })).unwrap();
    let Block::Paragraph { runs, .. } = &doc.blocks[0] else {
        panic!("{:#?}", doc.blocks)
    };
    assert!(
        runs.iter()
            .any(|run| run.footnote.as_deref() == Some("src"))
    );
    assert_eq!(doc.footnotes.len(), 1);
    assert_eq!(texts(&doc.footnotes[0].1), "Group risk data.");
    let Block::List { items, .. } = &doc.blocks[1] else {
        panic!("{:#?}", doc.blocks)
    };
    assert_eq!(items[0].checked, Some(true));
    assert_eq!(items[1].checked, Some(false));
    assert!(
        matches!(&doc.blocks[2], Block::Code { text, language } if text == "select 1;\n" && language.as_deref() == Some("sql"))
    );
    assert!(matches!(
        &doc.blocks[3],
        Block::Callout {
            tone: Tone::Warning,
            ..
        }
    ));
    assert!(matches!(doc.blocks[4], Block::Rule));
}

#[test]
fn a_paragraph_holding_only_an_image_becomes_an_image_block() {
    let doc = parse_document(&json!({ "format": "docx", "content": [
        "![Org chart](assets/org.png \"Figure 1\")"
    ] }))
    .unwrap();
    assert!(
        matches!(&doc.blocks[0], Block::Image { path, alt, caption, .. }
        if path == "assets/org.png" && alt == "Org chart" && caption.as_deref() == Some("Figure 1"))
    );
}

#[test]
fn typed_blocks_cover_the_rich_elements() {
    let doc = parse_document(&json!({ "format": "docx", "content": [
        { "type": "heading", "level": 2, "text": "Results **now**" },
        { "type": "paragraph", "text": "Lead text", "style": "lead", "align": "centre" },
        { "type": "list", "ordered": true, "start": 3, "items": ["a", { "text": "b", "items": ["b1"] }] },
        { "type": "table", "columns": [{ "header": "Region" }, { "header": "Q3", "align": "right", "format": "#,##0" }],
          "rows": [["APAC", 1190.4], ["EMEA", 2210]], "caption": "Exposure", "style": "striped" },
        { "type": "callout", "tone": "info", "title": "Note", "text": "Read this" },
        { "type": "quote", "text": "Quoted", "attribution": "Someone" },
        { "type": "code", "code": "x = 1", "language": "python" },
        { "type": "kpis", "items": [{ "label": "NIM", "value": "1.92%", "delta": "+3 bp" }] },
        { "type": "chart", "chart": { "type": "column", "categories": ["Q1", "Q2"], "series": [{ "name": "Rev", "values": [1, 2] }] }, "caption": "Trend" },
        { "type": "image", "path": "a.png", "alt": "A", "width": "50%" },
        { "type": "pageBreak" }, { "type": "rule" }, { "type": "toc" }
    ] })).unwrap();
    assert_eq!(doc.blocks.len(), 13);
    let Block::Table { rows, .. } = &doc.blocks[3] else {
        panic!()
    };
    assert_eq!(texts(&rows[0][1]), "1,190");
    assert!(
        matches!(&doc.blocks[8], Block::Chart { chart, .. } if chart.kind == ChartKind::Column && chart.series[0].values == vec![1.0, 2.0])
    );
}

#[test]
fn the_first_spec_shape_still_parses() {
    let doc = parse_document(&json!({ "format": "docx", "paragraphs": [
        { "type": "heading", "level": 1, "text": "Title" },
        { "type": "paragraph", "text": "Hello <World> & friends" },
        { "type": "table", "rows": [["a", "b"], ["c", "d"]] }
    ] }))
    .unwrap();
    assert_eq!(doc.blocks.len(), 3);
    let Block::Paragraph { runs, .. } = &doc.blocks[1] else {
        panic!()
    };
    assert_eq!(texts(runs), "Hello <World> & friends");
    assert!(
        matches!(&doc.blocks[2], Block::Table { has_header: true, rows, .. } if rows.len() == 1)
    );
}

#[test]
fn page_header_footer_cover_and_toc_settings_parse() {
    let doc = parse_document(&json!({ "format": "docx", "theme": "modern",
        "page": { "size": "Letter", "orientation": "landscape", "margins": 20 },
        "properties": { "title": "Review", "author": "Risk" },
        "cover": { "title": "Review", "subtitle": "Q3", "date": "7 December 2026" },
        "toc": { "depth": 2 },
        "header": "Internal", "footer": { "left": "Risk", "right": "Page {page} of {pages}" },
        "content": [] }))
    .unwrap();
    assert_eq!(doc.palette.name, "modern");
    assert!(doc.page.landscape);
    assert_eq!(doc.page.size_mm, (215.9, 279.4));
    assert_eq!(doc.page.margins_mm, [20.0; 4]);
    assert_eq!(doc.toc.map(|toc| toc.depth), Some(2));
    assert_eq!(
        doc.header.as_ref().map(|band| band.right.as_str()),
        Some("Internal")
    );
    assert_eq!(
        doc.footer.as_ref().map(|band| band.left.as_str()),
        Some("Risk")
    );
    assert_eq!(
        doc.cover.as_ref().map(|cover| cover.title.as_str()),
        Some("Review")
    );
}

#[test]
fn mistakes_name_the_block_and_field() {
    let unknown_type =
        parse_document(&json!({ "format": "docx", "content": [{ "type": "banner" }] }))
            .unwrap_err()
            .to_string();
    assert!(
        unknown_type.contains("content[0]") && unknown_type.contains("banner"),
        "{unknown_type}"
    );
    let unknown_field = parse_document(&json!({ "format": "docx", "content": [{ "type": "heading", "text": "x", "colour": "red" }] })).unwrap_err().to_string();
    assert!(
        unknown_field.contains("content[0]") && unknown_field.contains("colour"),
        "{unknown_field}"
    );
    let bad_level = parse_document(
        &json!({ "format": "docx", "content": [{ "type": "heading", "level": 9, "text": "x" }] }),
    )
    .unwrap_err()
    .to_string();
    assert!(bad_level.contains("level"), "{bad_level}");
    let bad_page =
        parse_document(&json!({ "format": "docx", "page": { "size": "B9" }, "content": [] }))
            .unwrap_err()
            .to_string();
    assert!(bad_page.contains("B9"), "{bad_page}");
}

#[test]
fn raw_html_in_markdown_is_kept_as_plain_text_not_markup() {
    let doc =
        parse_document(&json!({ "format": "docx", "content": ["Before <b>bold?</b> after"] }))
            .unwrap();
    let Block::Paragraph { runs, .. } = &doc.blocks[0] else {
        panic!()
    };
    assert_eq!(texts(runs), "Before <b>bold?</b> after");
    assert!(runs.iter().all(|run| !run.bold));
}
