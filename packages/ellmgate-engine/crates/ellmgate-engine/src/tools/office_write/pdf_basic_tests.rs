use serde_json::json;

use super::{basic_layout, basic_spec};

fn data(spec: serde_json::Value) -> serde_json::Value {
    ellmgate_office::render_input(&spec, &ellmgate_office::NoAssets)
        .map(|input| input.data)
        .unwrap_or_else(|error| panic!("{error}"))
}

#[test]
fn a_flow_document_maps_to_basic_pdf_items_and_names_what_it_leaves_out() {
    let data = data(json!({
        "format": "pdf",
        "properties": { "title": "Review", "author": "Risk" },
        "cover": { "title": "Review", "subtitle": "Q3" },
        "toc": true,
        "footer": { "right": "Page {page}" },
        "content": [
            "# Summary\n\nFell **4%**.[^n]\n\n1. one\n2. two\n    - nested\n\n[^n]: Source.",
            { "type": "table", "columns": [{ "header": "Region" }, { "header": "Q3" }], "rows": [["APAC", 1190]] },
            { "type": "chart", "chart": { "type": "pie", "categories": ["x"], "series": [{ "name": "S", "values": [1] }] } },
            { "type": "callout", "title": "Action", "text": "Close it." },
            { "type": "kpis", "items": [{ "label": "NIM", "value": "1.92%", "delta": "+3 bp" }] },
            { "type": "code", "code": "select 1;" },
            { "type": "quote", "text": "Steady.", "attribution": "Chair" }
        ]
    }));
    let layout = basic_layout(&data);
    let texts: Vec<String> = layout
        .items
        .iter()
        .map(|item| item["text"].as_str().unwrap_or_default().to_string())
        .collect();
    assert_eq!(layout.items[0]["type"], "heading");
    assert_eq!(layout.items[0]["text"], "Review");
    assert!(texts.contains(&String::from("Fell 4%.[n]")), "{texts:?}");
    assert!(texts.contains(&String::from("1. one")), "{texts:?}");
    assert!(texts.contains(&String::from("    - nested")), "{texts:?}");
    assert!(
        texts.contains(&String::from("NIM: 1.92% (+3 bp)")),
        "{texts:?}"
    );
    assert!(
        texts.contains(&String::from("\"Steady.\" - Chair")),
        "{texts:?}"
    );
    assert!(texts.contains(&String::from("[n] Source.")), "{texts:?}");
    let table = layout
        .items
        .iter()
        .find(|item| item["type"] == "table")
        .unwrap_or_else(|| panic!("no table"));
    assert_eq!(table["rows"], json!([["Region", "Q3"], ["APAC", "1190"]]));
    let omitted: Vec<&str> = layout.omitted.iter().copied().collect();
    assert_eq!(
        omitted,
        ["charts", "headers and footers", "the table of contents"]
    );
    let spec = basic_spec(&data, &layout);
    assert_eq!(spec["metadata"]["title"], "Review");
    assert_eq!(spec["pages"][0]["content"], json!(layout.items));
}

#[test]
fn a_plain_document_leaves_nothing_out() {
    let layout = basic_layout(&data(json!({ "format": "pdf", "content": ["Just text."] })));
    assert!(layout.omitted.is_empty());
    assert_eq!(
        layout.items,
        vec![json!({ "type": "text", "text": "Just text." })]
    );
}
