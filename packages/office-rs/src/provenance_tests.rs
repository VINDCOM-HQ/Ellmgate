use serde_json::json;

use super::{GENERATED, VERSION, stamp};
use crate::package::Package;
use crate::testkit::docx_with;
use crate::{Format, NoAssets, create, edit};

fn custom(bytes: &[u8]) -> String {
    let package = Package::open(bytes).unwrap();
    String::from_utf8(
        package
            .part("docProps/custom.xml")
            .unwrap_or_default()
            .to_vec(),
    )
    .unwrap()
}

fn assert_stamped(bytes: &[u8]) {
    let package = Package::open(bytes).unwrap();
    let text = custom(bytes);
    assert!(text.contains(&format!(r#"name="{GENERATED}""#)), "{text}");
    assert!(text.contains(&format!(r#"name="{VERSION}""#)), "{text}");
    assert!(text.contains(ellmgate_product_version::current()), "{text}");
    let rels = String::from_utf8(package.part("_rels/.rels").unwrap().to_vec()).unwrap();
    assert!(rels.contains("relationships/custom-properties"), "{rels}");
    let types = String::from_utf8(package.part("[Content_Types].xml").unwrap().to_vec()).unwrap();
    assert!(
        types.contains(r#"PartName="/docProps/custom.xml""#),
        "{types}"
    );
}

#[test]
fn every_created_format_carries_the_provenance_properties() {
    let docx = create(
        Format::Docx,
        &json!({ "format": "docx", "content": ["x"] }),
        &NoAssets,
    )
    .unwrap();
    let xlsx = create(
        Format::Xlsx,
        &json!({ "format": "xlsx", "sheets": [{ "name": "S", "rows": [["x"]] }] }),
        &NoAssets,
    )
    .unwrap();
    let pptx = create(
        Format::Pptx,
        &json!({ "format": "pptx", "slides": [{ "title": "x" }] }),
        &NoAssets,
    )
    .unwrap();
    for bytes in [&docx.bytes, &xlsx.bytes, &pptx.bytes] {
        assert_stamped(bytes);
    }
}

#[test]
fn edits_stamp_once_and_keep_existing_custom_properties() {
    let existing = r#"<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="Classification"><vt:lpwstr>Internal</vt:lpwstr></property></Properties>"#;
    let original = docx_with(
        r#"<w:p><w:r><w:t>Hello</w:t></w:r></w:p>"#,
        &[("docProps/custom.xml", existing)],
    );
    let spec = json!({ "format": "docx", "mode": "edit", "operations": [{ "type": "replaceText", "find": "Hello", "replace": "Hi" }] });
    let once = edit(Format::Docx, &original, &spec, &NoAssets).unwrap();
    let twice = edit(Format::Docx, &once.bytes, &json!({ "format": "docx", "mode": "edit", "operations": [{ "type": "replaceText", "find": "Hi", "replace": "Hey" }] }), &NoAssets).unwrap();
    assert_stamped(&twice.bytes);
    let text = custom(&twice.bytes);
    assert!(
        text.contains("Classification") && text.contains("Internal"),
        "{text}"
    );
    assert_eq!(text.matches(GENERATED).count(), 1, "{text}");
    assert_eq!(text.matches(r#"pid="2""#).count(), 1, "{text}");
}

#[test]
fn stamping_bytes_that_are_not_a_package_fails_cleanly() {
    assert!(stamp(b"not a zip").is_err());
}

#[test]
fn pdfs_carry_the_provenance_keys_in_their_info_dictionary() {
    let stamped = super::stamp_pdf(&crate::testkit::pdf(&["one"])).unwrap();
    let doc = lopdf::Document::load_mem(&stamped).unwrap();
    let info_id = doc.trailer.get(b"Info").unwrap().as_reference().unwrap();
    let info = doc.get_dictionary(info_id).unwrap();
    assert!(info.get(b"Title").is_ok());
    assert_eq!(
        info.get(b"Ellmgate.Generated").unwrap().as_str().unwrap(),
        b"true"
    );
    assert_eq!(
        info.get(b"Ellmgate.ProductVersion")
            .unwrap()
            .as_str()
            .unwrap(),
        ellmgate_product_version::current().as_bytes()
    );
    assert!(super::stamp_pdf(b"%PDF-broken").is_err());
}
