use serde_json::json;

use super::{Content, excel_serial, is_date_format, looks_numeric_text, parse};

#[test]
fn scalars_become_numbers_text_booleans_blanks_or_formulas() {
    assert_eq!(
        parse(&json!(3.5), "S!A1", false).unwrap().content,
        Content::Number(3.5)
    );
    assert_eq!(
        parse(&json!(true), "S!A1", false).unwrap().content,
        Content::Bool(true)
    );
    assert_eq!(
        parse(&json!(null), "S!A1", false).unwrap().content,
        Content::Blank
    );
    assert_eq!(
        parse(&json!("=SUM(A1:A3)"), "S!A1", false).unwrap().content,
        Content::Formula(String::from("SUM(A1:A3)"))
    );
    assert_eq!(
        parse(&json!("="), "S!A1", false).unwrap().content,
        Content::Text(String::from("="))
    );
}

#[test]
fn objects_carry_formats_styles_links_and_literal_text() {
    let cell = parse(
        &json!({ "text": "=not a formula", "style": "note", "link": "https://example.com", "note": "Hi" }),
        "S!A1",
        false,
    )
    .unwrap();
    assert_eq!(cell.content, Content::Text(String::from("=not a formula")));
    assert!(cell.literal);
    assert_eq!(cell.link.as_deref(), Some("https://example.com"));
    assert_eq!(cell.note.as_deref(), Some("Hi"));
    assert_eq!(cell.style, Some(json!("note")));
}

#[test]
fn object_formulas_drop_a_leading_equals() {
    let cell = parse(&json!({ "f": "=B1*2", "format": "0.0%" }), "S!A1", false).unwrap();
    assert_eq!(cell.content, Content::Formula(String::from("B1*2")));
    assert_eq!(cell.format.as_deref(), Some("0.0%"));
}

#[test]
fn unknown_keys_and_nested_values_are_refused_with_the_cell() {
    let error = parse(&json!({ "vale": 1 }), "S!B2", false)
        .unwrap_err()
        .to_string();
    assert!(error.contains("S!B2") && error.contains("vale"), "{error}");
    assert!(parse(&json!([1, 2]), "S!B2", false).is_err());
}

#[test]
fn dates_take_a_default_australian_format() {
    let cell = parse(&json!({ "date": "2026-12-07" }), "S!A1", false).unwrap();
    assert_eq!(cell.content, Content::Number(46_363.0));
    assert_eq!(cell.format.as_deref(), Some("dd/mm/yyyy"));
    let timed = parse(&json!({ "date": "2026-12-07T18:00" }), "S!A1", false).unwrap();
    assert_eq!(timed.content, Content::Number(46_363.75));
    assert_eq!(timed.format.as_deref(), Some("dd/mm/yyyy hh:mm"));
    assert!(parse(&json!({ "date": "07/12/2026" }), "S!A1", false).is_err());
}

#[test]
fn iso_strings_convert_only_in_date_columns() {
    assert_eq!(
        parse(&json!("2026-12-07"), "S!A1", true).unwrap().content,
        Content::Number(46_363.0)
    );
    assert_eq!(
        parse(&json!("2026-12-07"), "S!A1", false).unwrap().content,
        Content::Text(String::from("2026-12-07"))
    );
}

#[test]
fn serials_follow_the_excel_epoch() {
    assert_eq!(excel_serial("1900-03-01"), Some((61.0, false)));
    assert_eq!(excel_serial("2026-02-30"), None);
    assert_eq!(excel_serial("2028-02-29"), Some((46_812.0, false)));
    assert_eq!(excel_serial("2026-13-01"), None);
    assert_eq!(excel_serial("26-12-07"), None);
}

#[test]
fn date_formats_are_told_apart_from_number_formats() {
    assert!(is_date_format("dd/mm/yyyy"));
    assert!(is_date_format("d-mmm-yy"));
    assert!(!is_date_format("#,##0.00"));
    assert!(!is_date_format("\"days\" 0"));
    assert!(!is_date_format("[Red]0.0%"));
}

#[test]
fn numbers_written_as_text_are_recognised() {
    assert!(looks_numeric_text("$1,250.00"));
    assert!(looks_numeric_text("12%"));
    assert!(looks_numeric_text("(4,500)"));
    assert!(!looks_numeric_text("1250"));
    assert!(!looks_numeric_text("FY26"));
    assert!(!looks_numeric_text("Q3 2026"));
}
