use super::{check, uses_structured_reference};

#[test]
fn ordinary_formulas_pass() {
    for formula in [
        "SUM(A1:A9)*1.1",
        "XLOOKUP(A2,Rates[Code],Rates[Rate])",
        "IF(B2>0,\"[ok] | fine\",\"\")",
        "HYPERLINK(\"https://example.com\",\"Site\")",
        "HYPERLINK(\"#Model!A1\",\"Jump\")",
        "HYPERLINK( \"mailto:a@example.com\" )",
        "'Q1 ''Plan'''!A1+'My Sheet'!B2",
        "Sheet1!A1+Data_2!B1",
        "_xlfn.TEXTJOIN(\",\",TRUE,A1:A3)",
    ] {
        assert!(check(formula, "S!A1").is_ok(), "{formula}");
    }
}

#[test]
fn functions_that_reach_outside_are_refused() {
    for formula in [
        "WEBSERVICE(\"https://example.com\")",
        "_xlfn.webservice(A1)",
        "IMAGE(\"https://example.com/a.png\")",
        "COPILOT(\"summarise\",A1:A9)",
        "RTD(\"x\",,\"y\")",
    ] {
        let error = check(formula, "S!C3").unwrap_err().to_string();
        assert!(error.starts_with("S!C3:"), "{formula}: {error}");
    }
}

#[test]
fn dde_and_external_workbooks_are_refused() {
    assert!(check("cmd|' /C calc'!A0", "S!A1").is_err());
    assert!(check("[Budget.xlsx]Sheet1!A1", "S!A1").is_err());
    assert!(check("'C:\\files\\[b.xlsx]S'!A1", "S!A1").is_err());
    assert!(check("[1]Sheet1!A1", "S!A1").is_err());
}

#[test]
fn hyperlinks_to_files_or_plain_http_are_refused() {
    assert!(check("HYPERLINK(\"file:///c:/x\")", "S!A1").is_err());
    assert!(check("HYPERLINK(\"http://example.com\")", "S!A1").is_err());
}

#[test]
fn structured_references_are_detected_outside_strings_only() {
    assert!(uses_structured_reference("SUM(Sales[Amount])"));
    assert!(!uses_structured_reference("\"[x]\"&A1"));
}

#[test]
fn newer_functions_are_listed_in_order_without_repeats() {
    assert_eq!(
        super::newer_functions(
            "LET(x,XLOOKUP(1,A:A,B:B),IF(x,_xlfn.XLOOKUP(2,A:A,B:B),\"FILTER(\"))"
        ),
        vec!["LET", "XLOOKUP"]
    );
    assert!(super::newer_functions("SUM(A1:A3)").is_empty());
}

#[test]
fn hyperlinks_must_name_a_safe_literal_target() {
    for formula in [
        "HYPERLINK(B2)",
        "HYPERLINK(A1,\"Open\")",
        "HYPERLINK(CONCAT(\"https://\",A1))",
        "HYPERLINK(\"https://example.com/\"&A1)",
        "HYPERLINK(\"#Model!A1\" & \"x\")",
        "HYPERLINK()",
    ] {
        let error = check(formula, "S!A1").unwrap_err().to_string();
        assert!(error.contains("HYPERLINK"), "{formula}: {error}");
    }
}

#[test]
fn quoted_sheet_prefixes_that_name_paths_or_other_books_are_refused() {
    for formula in [
        r"'\\host\share\[Book1]Sheet1'!A1",
        "'//host/share/[Book1]Sheet1'!A1",
        "'https://example.com/[b.xlsx]S'!A1",
        "'[Book1]Sheet1'!A1",
        "SUM('a:b'!A1)",
        "[Book1]Sheet1!A1",
        "[Book1]'My Sheet'!A1",
        "Book1.xlsx!Total",
    ] {
        let error = check(formula, "S!A1").unwrap_err().to_string();
        assert!(error.contains("other workbooks"), "{formula}: {error}");
    }
}

#[test]
fn translation_language_and_python_functions_are_refused() {
    for formula in [
        "TRANSLATE(A1,\"en\",\"fr\")",
        "_xlfn.TRANSLATE(A1)",
        "DETECTLANGUAGE(A1)",
        "_xlfn.DETECTLANGUAGE(A1)",
        "_xlfn._xlws.PY(\"print(1)\",0)",
        "PY(\"x\",0)",
    ] {
        let error = check(formula, "S!A1").unwrap_err().to_string();
        assert!(error.contains("is not allowed"), "{formula}: {error}");
    }
}
