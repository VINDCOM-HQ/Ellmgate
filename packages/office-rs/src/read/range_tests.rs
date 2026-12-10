use super::{CellRef, column_index, column_name, numbers, parse_cell, parse_sheet_range};

#[test]
fn page_ranges_expand_dedupe_and_clamp_to_the_total() {
    assert_eq!(numbers("1-3, 2, 9", 5).unwrap(), vec![1, 2, 3]);
    assert_eq!(numbers("4-10", 5).unwrap(), vec![4, 5]);
}

#[test]
fn page_ranges_reject_zero_reversed_and_empty_selections() {
    assert!(numbers("0", 5).is_err());
    assert!(numbers("3-1", 5).is_err());
    assert!(numbers("7", 5).is_err());
    assert!(numbers("two", 5).is_err());
}

#[test]
fn columns_convert_both_ways() {
    assert_eq!(column_index("A"), Some(1));
    assert_eq!(column_index("z"), Some(26));
    assert_eq!(column_index("AA"), Some(27));
    assert_eq!(column_index("XFD"), Some(16_384));
    assert_eq!(column_index("ABCD"), None);
    assert_eq!(column_name(1), "A");
    assert_eq!(column_name(28), "AB");
    assert_eq!(column_name(16_384), "XFD");
}

#[test]
fn cells_parse_with_or_without_absolute_markers() {
    assert_eq!(parse_cell("$B$12"), Some(CellRef { col: 2, row: 12 }));
    assert_eq!(parse_cell("B0"), None);
    assert_eq!(parse_cell("12"), None);
}

#[test]
fn sheet_ranges_accept_sheet_only_cells_only_and_quoted_names() {
    let whole = parse_sheet_range("Model").unwrap();
    assert_eq!(whole.sheet.as_deref(), Some("Model"));
    assert!(whole.from.is_none());

    let cells = parse_sheet_range("A1:C3").unwrap();
    assert_eq!(cells.sheet, None);
    assert!(cells.contains(CellRef { col: 2, row: 2 }));
    assert!(!cells.contains(CellRef { col: 4, row: 2 }));

    let quoted = parse_sheet_range("'Q3 ''final'''!B2").unwrap();
    assert_eq!(quoted.sheet.as_deref(), Some("Q3 'final'"));
    assert!(quoted.contains(CellRef { col: 2, row: 2 }));
    assert!(!quoted.contains(CellRef { col: 2, row: 3 }));

    assert!(parse_sheet_range("Model!A1:ZZZZ9").is_err());
}
