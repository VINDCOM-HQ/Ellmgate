use super::shift_formula;
use crate::testkit::xlsx;
use crate::{Format, OfficeError, ReadOptions, read_view};

const STYLES: &str = r#"<styleSheet xmlns="urn:x"><numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0"/></numFmts><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="10"/><xf numFmtId="164"/><xf numFmtId="14"/></cellXfs></styleSheet>"#;

fn sheet(rows: &str) -> String {
    format!("<sheetData>{rows}</sheetData>")
}

fn read(bytes: &[u8], range: Option<&str>) -> String {
    let options = ReadOptions {
        range: range.map(str::to_string),
        max_lines: None,
    };
    read_view(Format::Xlsx, bytes, &options).unwrap()
}

#[test]
fn shows_strings_numbers_booleans_errors_and_formats_by_row() {
    let data = sheet(
        r#"<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" s="1"><v>0.04</v></c><c r="C2" t="b"><v>1</v></c><c r="D2" t="e"><v>#DIV/0!</v></c></row>"#,
    );
    let bytes = xlsx(
        &[("Inputs", &data)],
        &["Assumption", "Value", "Growth \"rate\""],
        Some(STYLES),
    );
    let out = read(&bytes, None);
    assert!(out.starts_with("Excel workbook, 1 sheet"), "{out}");
    assert!(out.contains("Sheet \"Inputs\""), "{out}");
    assert!(
        out.contains("row 1  A1 \"Assumption\" | B1 \"Value\""),
        "{out}"
    );
    assert!(
        out.contains("row 2  A2 \"Growth \\\"rate\\\"\" | B2 0.04 [0.00%] | C2 TRUE | D2 #DIV/0!"),
        "{out}"
    );
}

#[test]
fn formulas_show_their_cached_value_and_custom_format() {
    let data = sheet(
        r#"<row r="5"><c r="B5" s="2"><f>Inputs!B3*(1+Inputs!B2)</f><v>1300000</v></c><c r="C5" t="str"><f>"x"&amp;A1</f><v>xA</v></c></row>"#,
    );
    let bytes = xlsx(&[("Model", &data)], &[], Some(STYLES));
    let out = read(&bytes, None);
    assert!(
        out.contains("B5 =Inputs!B3*(1+Inputs!B2) → 1300000 [\"$\"#,##0]"),
        "{out}"
    );
    assert!(out.contains("C5 =\"x\"&A1 → \"xA\""), "{out}");
}

#[test]
fn dates_show_the_calendar_date_beside_the_serial() {
    let data = sheet(r#"<row r="1"><c r="A1" s="3"><v>46363</v></c></row>"#);
    let bytes = xlsx(&[("Dates", &data)], &[], Some(STYLES));
    let out = read(&bytes, None);
    assert!(out.contains("A1 46363 (2026-12-07) [d/mm/yyyy]"), "{out}");
}

#[test]
fn shared_formulas_are_expanded_for_each_cell() {
    let data = sheet(
        r#"<row r="2"><c r="C2"><f t="shared" ref="C2:C4" si="0">A2*$B$1+SUM(A$2:A2)</f><v>1</v></c></row><row r="3"><c r="C3"><f t="shared" si="0"/><v>2</v></c></row>"#,
    );
    let bytes = xlsx(&[("S", &data)], &[], None);
    let out = read(&bytes, None);
    assert!(out.contains("C3 =A3*$B$1+SUM(A$2:A3) → 2"), "{out}");
}

#[test]
fn sheet_details_include_frozen_panes_hidden_state_merges_and_names() {
    let first = format!(
        r#"<dimension ref="A1:D9"/><sheetViews><sheetView><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews>{}<mergeCells count="1"><mergeCell ref="A1:D1"/></mergeCells>"#,
        sheet(r#"<row r="1"><c r="A1" t="inlineStr"><is><t>Title</t></is></c></row>"#)
    );
    let bytes = xlsx(&[("Main", &first), ("Calc", &sheet(""))], &[], None);
    let out = read(&bytes, None);
    assert!(
        out.contains("Sheet \"Main\" (A1:D9, frozen at A2)"),
        "{out}"
    );
    assert!(out.contains("merged: A1:D1"), "{out}");
    assert!(out.contains("A1 \"Title\""), "{out}");
    assert!(out.contains("Sheet \"Calc\" (empty)"), "{out}");
}

#[test]
fn a_range_limits_the_view_to_one_sheet_and_its_cells() {
    let rows = sheet(
        r#"<row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>2</v></c></row><row r="2"><c r="A2"><v>3</v></c><c r="B2"><v>4</v></c></row>"#,
    );
    let bytes = xlsx(&[("One", &rows), ("Two", &rows)], &[], None);
    let out = read(&bytes, Some("Two!B1:B2"));
    assert!(!out.contains("Sheet \"One\""), "{out}");
    assert!(out.contains("row 1  B1 2"), "{out}");
    assert!(out.contains("row 2  B2 4"), "{out}");
    assert!(!out.contains("A1 1"), "{out}");
}

#[test]
fn an_unknown_sheet_in_the_range_is_reported() {
    let bytes = xlsx(&[("One", &sheet(""))], &[], None);
    let options = ReadOptions {
        range: Some(String::from("Missing!A1")),
        max_lines: None,
    };
    let error = read_view(Format::Xlsx, &bytes, &options).unwrap_err();
    assert!(
        matches!(error, OfficeError::Invalid(ref text) if text.contains("One")),
        "{error}"
    );
}

#[test]
fn a_large_sheet_stops_at_the_line_limit_with_a_hint() {
    let rows: String = (1..=50)
        .map(|row| format!(r#"<row r="{row}"><c r="A{row}"><v>{row}</v></c></row>"#))
        .collect();
    let bytes = xlsx(&[("Big", &sheet(&rows))], &[], None);
    let options = ReadOptions {
        range: None,
        max_lines: Some(10),
    };
    let out = read_view(Format::Xlsx, &bytes, &options).unwrap();
    assert!(out.contains("view stopped after 10 lines"), "{out}");
    assert!(out.contains("Sheet1!A1:H200"), "{out}");
}

#[test]
fn shifting_moves_only_relative_parts_and_leaves_strings_and_functions() {
    assert_eq!(shift_formula("A1+$B$2+C$3+$D4", 1, 2), "C2+$B$2+E$3+$D5");
    assert_eq!(shift_formula("LOG10(A1)&\"A1\"", 2, 0), "LOG10(A3)&\"A1\"");
    assert_eq!(shift_formula("Sheet2!A1*2", 1, 0), "Sheet2!A2*2");
}
