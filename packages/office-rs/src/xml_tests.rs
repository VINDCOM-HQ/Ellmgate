use super::{Element, Node, escape, local_part, parse};
use crate::OfficeError;

#[test]
fn parses_nested_elements_with_attributes_and_text() {
    let root = parse(
        r#"<?xml version="1.0"?><w:p xmlns:w="urn:w"><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t xml:space="preserve">Hi </w:t></w:r></w:p>"#,
    )
    .unwrap();
    assert_eq!(root.name, "w:p");
    assert_eq!(root.local(), "p");
    let style = root
        .child("pPr")
        .and_then(|ppr| ppr.child("pStyle"))
        .unwrap();
    assert_eq!(style.attr("val"), Some("Heading1"));
    assert_eq!(root.text(), "Hi ");
}

#[test]
fn resolves_predefined_and_numeric_entities_in_text_and_attributes() {
    let root = parse(r#"<a v="x &amp; &#x41;">&lt;b&gt; &amp; &#233;</a>"#).unwrap();
    assert_eq!(root.text(), "<b> & é");
    assert_eq!(root.attr("v"), Some("x & A"));
}

#[test]
fn refuses_a_document_type_declaration() {
    let error =
        parse(r#"<?xml version="1.0"?><!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>"#).unwrap_err();
    assert!(matches!(error, OfficeError::Malformed(_)), "{error}");
}

#[test]
fn refuses_unknown_entities() {
    assert!(parse("<a>&custom;</a>").is_err());
}

#[test]
fn refuses_nesting_deeper_than_the_limit() {
    let deep = format!("{}{}", "<a>".repeat(600), "</a>".repeat(600));
    assert!(matches!(parse(&deep), Err(OfficeError::Limit(_))));
}

#[test]
fn refuses_text_with_no_root_element() {
    assert!(parse("just text").is_err());
}

#[test]
fn descendants_are_found_in_document_order() {
    let root = parse("<r><a><t>1</t></a><t>2</t><b><c><t>3</t></c></b></r>").unwrap();
    let texts: Vec<String> = root.descendants("t").iter().map(|e| e.text()).collect();
    assert_eq!(texts, vec!["1", "2", "3"]);
}

#[test]
fn children_named_skips_text_and_other_names() {
    let root = parse("<r>x<a/>y<b/><a/></r>").unwrap();
    assert_eq!(root.children_named("a").count(), 2);
    assert_eq!(root.elements().count(), 3);
    assert!(matches!(root.children.first(), Some(Node::Text(text)) if text == "x"));
}

#[test]
fn qualified_attribute_lookup_prefers_an_exact_match() {
    let root = parse(r#"<a xmlns:r="urn:r" id="7" r:id="rId3"/>"#).unwrap();
    assert_eq!(root.attr_q("r:id"), Some("rId3"));
    assert_eq!(root.attr_q("id"), Some("7"));
}

#[test]
fn escape_covers_markup_characters() {
    assert_eq!(
        escape(r#"<a & "b">'"#),
        "&lt;a &amp; &quot;b&quot;&gt;&apos;"
    );
}

#[test]
fn local_part_strips_a_prefix() {
    assert_eq!(local_part("w:tbl"), "tbl");
    assert_eq!(local_part("tbl"), "tbl");
}

#[test]
fn a_byte_order_mark_is_ignored() {
    let element: Element = parse("\u{feff}<a/>").unwrap();
    assert_eq!(element.local(), "a");
}

#[test]
fn serialise_round_trips_attributes_text_and_namespaces() {
    let source = r#"<w:p xmlns:w="urn:w" w:rsidR="00A1"><w:r><w:t xml:space="preserve"> a &amp; b &lt;c&gt; </w:t></w:r><w:r/></w:p>"#;
    let tree = parse(source).unwrap();
    let text = super::serialise(&tree);
    assert_eq!(
        text,
        r#"<w:p xmlns:w="urn:w" w:rsidR="00A1"><w:r><w:t xml:space="preserve"> a &amp; b &lt;c&gt; </w:t></w:r><w:r/></w:p>"#
    );
    assert_eq!(parse(&text).unwrap(), tree);
}

#[test]
fn a_document_gets_an_xml_declaration() {
    let tree = parse("<a/>").unwrap();
    assert!(
        super::document(&tree)
            .starts_with(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#)
    );
}
