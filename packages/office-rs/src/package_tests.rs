use super::{Limits, Package, rels_path, resolve_target};
use crate::OfficeError;
use crate::testkit::{zip_of, zip_text};

#[test]
fn opens_parts_and_skips_folder_entries() {
    let bytes = zip_text(&[("word/", ""), ("word/document.xml", "<a/>")]);
    let package = Package::open(&bytes).unwrap();
    assert_eq!(
        package.names().collect::<Vec<_>>(),
        vec!["word/document.xml"]
    );
    assert_eq!(package.part("word/document.xml"), Some(&b"<a/>"[..]));
    assert_eq!(package.part("/word/document.xml"), Some(&b"<a/>"[..]));
}

#[test]
fn refuses_data_that_is_not_a_zip() {
    assert!(matches!(
        Package::open(b"plain text"),
        Err(OfficeError::Malformed(_))
    ));
}

#[test]
fn refuses_traversal_and_absolute_part_names() {
    for name in [
        "../evil.xml",
        "word/../../evil.xml",
        "C:/evil.xml",
        "a\\b.xml",
    ] {
        let bytes = zip_text(&[(name, "<a/>")]);
        let error = Package::open(&bytes).unwrap_err();
        assert!(matches!(error, OfficeError::Limit(_)), "{name}: {error}");
    }
}

#[test]
fn refuses_more_entries_than_the_limit() {
    let names: Vec<String> = (0..5).map(|index| format!("p{index}.xml")).collect();
    let parts: Vec<(&str, &[u8])> = names.iter().map(|n| (n.as_str(), &b"<a/>"[..])).collect();
    let limits = Limits {
        max_entries: 4,
        ..Limits::default()
    };
    assert!(matches!(
        Package::open_with(&zip_of(&parts), &limits),
        Err(OfficeError::Limit(_))
    ));
}

#[test]
fn refuses_a_highly_compressed_entry() {
    let bomb = vec![b'a'; 4 * 1024 * 1024];
    let bytes = zip_of(&[("bomb.xml", &bomb)]);
    let limits = Limits {
        max_ratio: 50,
        ..Limits::default()
    };
    assert!(matches!(
        Package::open_with(&bytes, &limits),
        Err(OfficeError::Limit(_))
    ));
}

#[test]
fn refuses_more_uncompressed_data_than_the_limit() {
    let data = vec![7u8; 64 * 1024];
    let bytes = zip_of(&[("a.bin", &data), ("b.bin", &data)]);
    let limits = Limits {
        max_total_bytes: 100 * 1024,
        max_ratio: u64::MAX,
        ..Limits::default()
    };
    assert!(matches!(
        Package::open_with(&bytes, &limits),
        Err(OfficeError::Limit(_))
    ));
}

#[test]
fn reads_relationships_and_resolves_targets() {
    let rels = r#"<Relationships xmlns="urn:r"><Relationship Id="rId1" Type="http://x/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://x/relationships/hyperlink" Target="https://example.com" TargetMode="External"/></Relationships>"#;
    let bytes = zip_text(&[("word/_rels/document.xml.rels", rels)]);
    let package = Package::open(&bytes).unwrap();
    let found = package.relationships("word/document.xml").unwrap();
    assert_eq!(found.len(), 2);
    assert_eq!(found[0].kind, "styles");
    assert_eq!(found[0].target, "word/styles.xml");
    assert!(!found[0].external);
    assert!(found[1].external);
    assert_eq!(found[1].target, "https://example.com");
}

#[test]
fn missing_relationships_are_empty() {
    let package = Package::open(&zip_text(&[("a.xml", "<a/>")])).unwrap();
    assert!(package.relationships("a.xml").unwrap().is_empty());
}

#[test]
fn rels_path_names_the_sidecar_part() {
    assert_eq!(
        rels_path("word/document.xml"),
        "word/_rels/document.xml.rels"
    );
    assert_eq!(rels_path(""), "_rels/.rels");
}

#[test]
fn resolve_target_handles_parent_and_absolute_targets() {
    assert_eq!(
        resolve_target("ppt/slides/slide1.xml", "../slideLayouts/slideLayout2.xml"),
        "ppt/slideLayouts/slideLayout2.xml"
    );
    assert_eq!(
        resolve_target("word/document.xml", "/word/media/a.png"),
        "word/media/a.png"
    );
    assert_eq!(resolve_target("", "word/document.xml"), "word/document.xml");
}

#[test]
fn main_part_follows_the_office_document_relationship() {
    let bytes = crate::testkit::docx("<w:p/>");
    let package = Package::open(&bytes).unwrap();
    assert_eq!(package.main_part().unwrap(), "word/document.xml");
}

#[test]
fn parts_can_be_replaced_added_and_removed_then_repacked_in_order() {
    let bytes = zip_text(&[("a.xml", "<a/>"), ("b.xml", "<b/>")]);
    let mut package = Package::open(&bytes).unwrap();
    package.set("a.xml", b"<a2/>".to_vec());
    package.set("c.xml", b"<c/>".to_vec());
    package.remove("b.xml");
    let reopened = Package::open(&package.to_bytes().unwrap()).unwrap();
    assert_eq!(reopened.names().collect::<Vec<_>>(), vec!["a.xml", "c.xml"]);
    assert_eq!(reopened.part("a.xml"), Some(&b"<a2/>"[..]));
}
