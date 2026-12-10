use serde_json::{Value, json};

use crate::package::Package;
use crate::{Format, OfficeError, ReadOptions, Written, create, read_view};

fn build(spec: Value) -> Written {
    create(Format::Xlsx, &spec, &crate::NoAssets).unwrap_or_else(|error| panic!("{error}"))
}

fn view(written: &Written) -> String {
    read_view(Format::Xlsx, &written.bytes, &ReadOptions::default()).unwrap()
}

fn part(written: &Written, name: &str) -> String {
    let package = Package::open(&written.bytes).unwrap();
    String::from_utf8(package.part(name).unwrap_or_default().to_vec()).unwrap()
}

fn refused(spec: Value) -> String {
    match create(Format::Xlsx, &spec, &crate::NoAssets) {
        Err(OfficeError::Invalid(text)) => text,
        other => panic!("expected an Invalid error, got {other:?}"),
    }
}

#[test]
fn the_first_spec_shape_still_writes_a_workbook_with_a_styled_header() {
    let written = build(json!({ "format": "xlsx", "sheets": [
        { "name": "People", "data": [["Name", "Age"], ["Alice", 30], ["Bob", true]] }
    ] }));
    let out = view(&written);
    assert!(out.contains("row 1  A1 \"Name\" | B1 \"Age\""), "{out}");
    assert!(out.contains("row 2  A2 \"Alice\" | B2 30"), "{out}");
    assert!(out.contains("B3 TRUE"), "{out}");
    assert!(part(&written, "xl/styles.xml").contains("<b/>"));
    assert!(part(&written, "xl/worksheets/sheet1.xml").contains("<cols>"));
    assert!(written.summary.contains("1 sheet"), "{}", written.summary);
}

#[test]
fn formulas_are_evaluated_and_written_with_cached_results() {
    let written = build(json!({ "format": "xlsx", "sheets": [
        { "name": "Calc", "rows": [["Item", "Value"], ["a", 2], ["b", 3], ["Total", "=SUM(B2:B3)"]] }
    ] }));
    let out = view(&written);
    assert!(out.contains("B4 =SUM(B2:B3) → 5"), "{out}");
    assert!(written.findings.is_empty(), "{:?}", written.findings);
}

#[test]
fn formula_errors_come_back_as_findings_with_the_cell() {
    let written = build(json!({ "format": "xlsx", "sheets": [
        { "name": "Calc", "rows": [["Value", 4], ["Ratio", "=B1/0"], ["Bad", "=Missing!A1"]] }
    ] }));
    let text: Vec<String> = written.findings.iter().map(ToString::to_string).collect();
    assert!(
        text.iter()
            .any(|f| f.contains("Calc!B2") && f.contains("#DIV/0!")),
        "{text:?}"
    );
    assert!(
        text.iter()
            .any(|f| f.contains("Calc!B3") && f.contains("#REF!")),
        "{text:?}"
    );
}

#[test]
fn cross_sheet_formulas_and_defined_names_evaluate() {
    let written = build(json!({ "format": "xlsx",
        "names": { "Growth": "Inputs!$B$1" },
        "sheets": [
            { "name": "Inputs", "rows": [["Growth", 0.5]] },
            { "name": "Model", "rows": [["Base", 100], ["Next", "=B1*(1+Growth)"], ["Linked", "=Inputs!B1*10"]] }
        ] }));
    let out = view(&written);
    assert!(out.contains("B2 =B1*(1+Growth) → 150"), "{out}");
    assert!(out.contains("B3 =Inputs!B1*10 → 5"), "{out}");
    assert!(out.contains("name Growth = Inputs!$B$1"), "{out}");
}

#[test]
fn unsafe_formulas_are_refused_with_the_cell() {
    for formula in [
        "=WEBSERVICE(\"https://example.com\")",
        "=cmd|' /C calc'!A0",
        "=[Book1.xlsx]Sheet1!A1",
        "=HYPERLINK(\"file:///c:/windows\", \"x\")",
    ] {
        let message = refused(json!({ "format": "xlsx", "sheets": [
            { "name": "S", "rows": [["x", formula]] }
        ] }));
        assert!(message.contains("S!B1"), "{formula}: {message}");
    }
}

#[test]
fn structured_references_and_https_links_are_allowed() {
    build(
        json!({ "format": "xlsx", "sheets": [{ "name": "S", "rows": [
        ["Amount"], [1], [2], ["=HYPERLINK(\"https://example.com\", \"site\")"]
    ], "tables": [{ "range": "A1:A3", "name": "Amounts" }],
    "cells": { "C1": "=SUM(Amounts[Amount])" } }] }),
    );
}

#[test]
fn named_styles_and_number_formats_are_applied() {
    let written = build(
        json!({ "format": "xlsx", "sheets": [{ "name": "S", "rows": [
        ["Growth", { "v": 0.04, "style": "input", "format": "0.0%" }],
        ["Total", { "f": "B1*2", "style": "total" }]
    ] }] }),
    );
    let styles = part(&written, "xl/styles.xml");
    assert!(styles.contains("formatCode=\"0.0%\""), "{styles}");
    assert!(styles.contains("FF0000FF"), "{styles}");
    let out = view(&written);
    assert!(out.contains("B1 0.04 [0.0%]"), "{out}");
    assert!(out.contains("B2 =B1*2 → 0.08"), "{out}");
}

#[test]
fn dates_become_serial_numbers_with_an_australian_format() {
    let written = build(
        json!({ "format": "xlsx", "sheets": [{ "name": "S", "rows": [
        ["Due", { "date": "2026-12-07" }]
    ] }] }),
    );
    let out = view(&written);
    assert!(out.contains("B1 46363 (2026-12-07) [dd/mm/yyyy]"), "{out}");
}

#[test]
fn column_formats_apply_to_data_rows_and_iso_dates_in_date_columns_convert() {
    let written = build(json!({ "format": "xlsx", "sheets": [{ "name": "S",
        "columns": [{ "width": 20 }, { "format": "$#,##0.00" }, { "format": "dd/mm/yyyy" }],
        "rows": [["Item", "Cost", "Due"], ["Laptop", 1999.5, "2026-12-07"]] }] }));
    let out = view(&written);
    assert!(out.contains("B2 1999.5 [$#,##0.00]"), "{out}");
    assert!(out.contains("C2 46363 (2026-12-07) [dd/mm/yyyy]"), "{out}");
    assert!(out.contains("B1 \"Cost\""), "{out}");
}

#[test]
fn freeze_merges_autofilter_and_notes_are_written() {
    let written = build(json!({ "format": "xlsx", "sheets": [{ "name": "S",
        "freeze": "A2", "merges": ["A1:B1"], "autofilter": "A2:B3",
        "notes": { "B3": "Checked by finance" },
        "rows": [["Title", null], ["Key", "Val"], ["a", 1]] }] }));
    let out = view(&written);
    assert!(out.contains("frozen at A2"), "{out}");
    assert!(out.contains("merged: A1:B1"), "{out}");
    assert!(part(&written, "xl/worksheets/sheet1.xml").contains("<autoFilter ref=\"A2:B3\""));
    assert!(
        Package::open(&written.bytes)
            .unwrap()
            .names()
            .any(|n| n.starts_with("xl/comments"))
    );
}

#[test]
fn tables_take_their_headers_from_the_first_row_and_can_total() {
    let written = build(json!({ "format": "xlsx", "sheets": [{ "name": "S",
        "rows": [["Region", "Q3"], ["APAC", 1190], ["EMEA", 2210]],
        "tables": [{ "range": "A1:B3", "name": "Exposure", "style": "Medium4",
                     "totals": { "Region": "Total", "Q3": "sum" } }] }] }));
    let table = part(&written, "xl/tables/table1.xml");
    assert!(table.contains("displayName=\"Exposure\""), "{table}");
    assert!(table.contains("ref=\"A1:B4\""), "{table}");
    assert!(table.contains("name=\"Q3\""), "{table}");
    assert!(table.contains("TableStyleMedium4"), "{table}");
    assert!(table.contains("totalsRowFunction=\"sum\""), "{table}");
}

#[test]
fn charts_reference_sheet_ranges() {
    let written = build(json!({ "format": "xlsx", "sheets": [{ "name": "Model",
        "rows": [["Month", "Revenue"], ["Jul", 10], ["Aug", 12], ["Sep", 15]],
        "charts": [{ "type": "line", "title": "Revenue", "categories": "A2:A4",
                     "series": [{ "name": "Revenue", "values": "B2:B4" }], "anchor": "D2" }] }] }));
    let chart = part(&written, "xl/charts/chart1.xml");
    assert!(chart.contains("<c:lineChart>"), "{chart}");
    assert!(chart.contains("Model!$B$2:$B$4"), "{chart}");
    assert!(written.summary.contains("1 chart"), "{}", written.summary);
}

#[test]
fn conditional_formats_and_validations_are_written() {
    let written = build(json!({ "format": "xlsx", "sheets": [{ "name": "S",
        "rows": [["Score", "Rating"], [5, "Low"], [9, "High"]],
        "conditionalFormats": [
            { "range": "A2:A3", "type": "dataBar" },
            { "range": "A2:A3", "type": "cellValue", "operator": ">", "value": 8, "style": "good" }
        ],
        "validations": [{ "range": "B2:B40", "list": ["Low", "Medium", "High"], "prompt": "Pick a rating" }] }] }));
    let out = view(&written);
    assert!(
        out.contains("rules: 1 data validation, 2 conditional formats"),
        "{out}"
    );
}

#[test]
fn sheet_names_are_checked_before_anything_is_written() {
    let too_long =
        refused(json!({ "format": "xlsx", "sheets": [{ "name": "x".repeat(32), "rows": [] }] }));
    assert!(too_long.contains("31"), "{too_long}");
    let bad = refused(json!({ "format": "xlsx", "sheets": [{ "name": "Q3/Q4", "rows": [] }] }));
    assert!(bad.contains("Q3/Q4"), "{bad}");
    let duplicate = refused(json!({ "format": "xlsx", "sheets": [
        { "name": "Data", "rows": [] }, { "name": "data", "rows": [] }
    ] }));
    assert!(duplicate.contains("data"), "{duplicate}");
}

#[test]
fn numbers_stored_as_text_are_flagged() {
    let written = build(
        json!({ "format": "xlsx", "sheets": [{ "name": "S", "rows": [
        ["Amount", "$1,250.00"], ["Share", "12%"]
    ] }] }),
    );
    let text: Vec<String> = written.findings.iter().map(ToString::to_string).collect();
    assert!(
        text.iter()
            .any(|f| f.contains("S!B1") && f.contains("text")),
        "{text:?}"
    );
    assert!(text.iter().any(|f| f.contains("S!B2")), "{text:?}");
}

#[test]
fn unknown_fields_are_reported_with_their_path() {
    let message = refused(json!({ "format": "xlsx", "sheets": [{ "name": "S", "colums": [] }] }));
    assert!(message.contains("sheets[0]"), "{message}");
    assert!(message.contains("colums"), "{message}");
}

#[test]
fn document_properties_are_written() {
    let written = build(json!({ "format": "xlsx",
        "properties": { "title": "Forecast FY27", "author": "Finance" },
        "sheets": [{ "name": "S", "rows": [["x"]] }] }));
    let core = part(&written, "docProps/core.xml");
    assert!(core.contains("Forecast FY27"), "{core}");
    assert!(core.contains("Finance"), "{core}");
}

#[test]
fn a_workbook_needs_at_least_one_sheet() {
    let message = refused(json!({ "format": "xlsx", "sheets": [] }));
    assert!(message.contains("sheet"), "{message}");
}

#[test]
fn functions_that_need_newer_excel_are_flagged_once_per_function() {
    let written = build(
        json!({ "format": "xlsx", "sheets": [{ "name": "S", "rows": [
        ["Key", "Value"], ["a", 1], ["b", 2],
        ["find", "=XLOOKUP(\"b\",A2:A3,B2:B3)"], ["again", "=XLOOKUP(\"a\",A2:A3,B2:B3)"],
        ["list", "=_xlfn.TEXTJOIN(\",\",TRUE,A2:A3)"]
    ] }] }),
    );
    let text: Vec<String> = written.findings.iter().map(ToString::to_string).collect();
    let xlookup: Vec<&String> = text.iter().filter(|f| f.contains("XLOOKUP")).collect();
    assert_eq!(xlookup.len(), 1, "{text:?}");
    assert!(xlookup[0].contains("S!B4 and 1 more"), "{text:?}");
    assert!(
        xlookup[0].contains("Excel 2021 or Microsoft 365"),
        "{text:?}"
    );
    assert!(!text.iter().any(|f| f.contains("TEXTJOIN")), "{text:?}");
}
