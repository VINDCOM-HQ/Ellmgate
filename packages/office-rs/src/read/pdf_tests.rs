use lopdf::{Document, Object, dictionary};

use super::decode_text_string;
use crate::testkit::pdf;
use crate::{Format, OfficeError, ReadOptions, read_view};

fn read(bytes: &[u8], range: Option<&str>) -> String {
    let options = ReadOptions {
        range: range.map(str::to_string),
        max_lines: None,
    };
    read_view(Format::Pdf, bytes, &options).unwrap()
}

#[test]
fn lists_page_text_with_the_title() {
    let out = read(&pdf(&["First page text", "Second page"]), None);
    assert!(
        out.starts_with("PDF, 2 pages, version 1.7, title \"Fixture pack\""),
        "{out}"
    );
    assert!(out.contains("page 1\n  First page text"), "{out}");
    assert!(out.contains("page 2\n  Second page"), "{out}");
}

#[test]
fn a_page_range_limits_the_view() {
    let out = read(&pdf(&["one", "two", "three"]), Some("2"));
    assert!(!out.contains("page 1\n"), "{out}");
    assert!(out.contains("page 2\n  two"), "{out}");
    assert!(!out.contains("three"), "{out}");
}

#[test]
fn form_fields_are_listed_with_type_and_value() {
    let mut doc = Document::load_mem(&pdf(&["form"])).unwrap();
    let name_field = doc.add_object(dictionary! {
        "FT" => "Tx",
        "T" => Object::string_literal("ApplicantName"),
        "V" => Object::string_literal("Jo Citizen"),
    });
    let consent = doc.add_object(dictionary! {
        "FT" => "Btn",
        "T" => Object::string_literal("Consent"),
        "V" => Object::Name(b"Yes".to_vec()),
    });
    let kid = doc.add_object(dictionary! { "T" => Object::string_literal("Street") });
    let parent = doc.add_object(dictionary! {
        "FT" => "Tx",
        "T" => Object::string_literal("Address"),
        "Kids" => vec![kid.into()],
    });
    let form = doc.add_object(dictionary! {
        "Fields" => vec![name_field.into(), consent.into(), parent.into()],
    });
    let root_id = doc.trailer.get(b"Root").unwrap().as_reference().unwrap();
    doc.get_dictionary_mut(root_id)
        .unwrap()
        .set("AcroForm", form);
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).unwrap();

    let out = read(&bytes, None);
    assert!(out.contains("AcroForm with 3 fields"), "{out}");
    assert!(
        out.contains("field \"ApplicantName\" (text) = \"Jo Citizen\""),
        "{out}"
    );
    assert!(out.contains("field \"Consent\" (button) = Yes"), "{out}");
    assert!(
        out.contains("field \"Address.Street\" (text) = \"\""),
        "{out}"
    );
}

#[test]
fn data_that_is_not_a_pdf_is_malformed() {
    let error = read_view(Format::Pdf, b"%PDF-garbage", &ReadOptions::default()).unwrap_err();
    assert!(matches!(error, OfficeError::Malformed(_)), "{error}");
}

#[test]
fn text_strings_decode_utf16_and_latin1() {
    assert_eq!(
        decode_text_string(&[0xFE, 0xFF, 0x00, 0x41, 0x20, 0xAC]),
        "A€"
    );
    assert_eq!(decode_text_string(b"caf\xe9"), "café");
}
