use rust_xlsxwriter::Format;
use serde_json::json;

use super::apply;
use crate::write::theme::palette;

fn styled(style: serde_json::Value) -> Result<Format, String> {
    let theme = palette(None).unwrap();
    apply(Format::new(), &style, &theme, "S!A1").map_err(|error| error.to_string())
}

#[test]
fn named_styles_combine_with_plus() {
    let combined = styled(json!("input+currency")).unwrap();
    let expected = Format::new()
        .set_font_color(0x0000FF)
        .set_num_format("$#,##0.00;($#,##0.00);\"-\"");
    assert_eq!(combined, expected);
}

#[test]
fn unknown_names_list_the_choices() {
    let error = styled(json!("shiny")).unwrap_err();
    assert!(
        error.contains("S!A1") && error.contains("header, subheader"),
        "{error}"
    );
}

#[test]
fn custom_styles_set_font_fill_alignment_and_borders() {
    let custom = styled(json!({ "bold": true, "fill": "#D9E2F3", "align": "right", "border": "thin-bottom", "format": "0.0%" })).unwrap();
    let expected = Format::new()
        .set_bold()
        .set_background_color(0xD9E2F3)
        .set_pattern(rust_xlsxwriter::FormatPattern::Solid)
        .set_align(rust_xlsxwriter::FormatAlign::Right)
        .set_border_bottom(rust_xlsxwriter::FormatBorder::Thin)
        .set_num_format("0.0%");
    assert_eq!(custom, expected);
}

#[test]
fn custom_styles_refuse_unknown_keys_and_bad_values() {
    assert!(
        styled(json!({ "colour": "teal-ish" }))
            .unwrap_err()
            .contains("colour")
    );
    assert!(
        styled(json!({ "glow": true }))
            .unwrap_err()
            .contains("glow")
    );
    assert!(styled(json!({ "size": 200 })).unwrap_err().contains("size"));
    assert!(styled(json!(42)).is_err());
}

#[test]
fn a_list_of_styles_applies_in_order() {
    let layered = styled(json!(["total", { "colour": "#C00000" }])).unwrap();
    let expected = Format::new()
        .set_bold()
        .set_border_top(rust_xlsxwriter::FormatBorder::Thin)
        .set_border_bottom(rust_xlsxwriter::FormatBorder::Double)
        .set_font_color(0xC00000);
    assert_eq!(layered, expected);
}
