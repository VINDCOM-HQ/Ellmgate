use super::{Pos, address, area, area_text, pos, split_sheet};

#[test]
fn positions_are_zero_based_and_round_trip() {
    assert_eq!(pos("A1"), Some(Pos { row: 0, col: 0 }));
    assert_eq!(pos("$C$10"), Some(Pos { row: 9, col: 2 }));
    assert_eq!(address(Pos { row: 9, col: 2 }), "C10");
    assert_eq!(pos("XFE1"), None);
    assert_eq!(pos("A1048577"), None);
}

#[test]
fn areas_normalise_their_corners() {
    let found = area("C3:A1").unwrap();
    assert_eq!(area_text(found), "A1:C3");
    assert_eq!(found.rows(), 3);
    assert_eq!(area_text(area("B2").unwrap()), "B2");
    assert!(area("A1:nope").is_none());
}

#[test]
fn sheet_prefixes_are_split_and_unquoted() {
    assert_eq!(split_sheet("A1:B2"), (None, "A1:B2"));
    assert_eq!(
        split_sheet("=Model!A1"),
        (Some(String::from("Model")), "A1")
    );
    assert_eq!(
        split_sheet("'Q3 ''final'''!B2:B9"),
        (Some(String::from("Q3 'final'")), "B2:B9")
    );
}
