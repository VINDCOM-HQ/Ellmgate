use serde_json::json;

use super::{chart_space, chart_workbook};
use crate::chart::parse;
use crate::write::theme::palette;
use crate::xml;
use crate::{Format, ReadOptions, read_view};

fn chart(spec: serde_json::Value) -> crate::chart::Chart {
    parse(&spec, "chart").unwrap()
}

#[test]
fn every_chart_type_produces_well_formed_xml_with_cached_values() {
    for kind in [
        "column",
        "bar",
        "line",
        "area",
        "pie",
        "doughnut",
        "scatter",
        "stackedColumn",
        "stackedBar",
        "stackedArea",
        "percentColumn",
    ] {
        let model = chart(
            json!({ "type": kind, "title": "T", "categories": ["1", "2", "3"],
            "series": [{ "name": "A", "values": [1, 2.5, null] }, { "name": "B", "values": [3, 4, 5] }],
            "xAxis": "X", "yAxis": "Y", "dataLabels": true, "numberFormat": "#,##0" }),
        );
        let text = chart_space(&model, &palette(None).unwrap(), "Calibri");
        let root = xml::parse(&text).unwrap_or_else(|error| panic!("{kind}: {error}"));
        assert_eq!(root.local(), "chartSpace", "{kind}");
        assert!(text.contains("<c:v>2.5</c:v>"), "{kind}");
        assert!(!text.contains("NaN"), "{kind}");
        assert!(text.contains("Sheet1!$C$2:$C$4"), "{kind}");
    }
}

#[test]
fn bars_run_top_down_and_single_series_hide_the_legend() {
    let model =
        chart(json!({ "type": "bar", "categories": ["a", "b"], "series": [{ "values": [1, 2] }] }));
    let text = chart_space(&model, &palette(None).unwrap(), "Calibri");
    assert!(text.contains(r#"<c:barDir val="bar"/>"#));
    assert!(text.contains(r#"<c:orientation val="maxMin"/>"#));
    assert!(!text.contains("<c:legend>"));
    assert!(text.contains(r#"<c:autoTitleDeleted val="1"/>"#));
}

#[test]
fn pie_slices_take_palette_colours_and_show_percentages() {
    let model = chart(
        json!({ "type": "pie", "categories": ["a", "b"], "series": [{ "name": "Share", "values": [60, 40] }] }),
    );
    let theme = palette(None).unwrap();
    let text = chart_space(&model, &theme, "Calibri");
    assert!(text.contains(&format!("{:06X}", theme.series[1])));
    assert!(text.contains(r#"<c:showPercent val="1"/>"#));
    assert!(text.contains("<c:legend>"));
}

#[test]
fn the_embedded_workbook_holds_the_chart_data() {
    let model = chart(
        json!({ "type": "column", "categories": ["Q1", "Q2"], "series": [{ "name": "Rev", "values": [10, 12] }] }),
    );
    let bytes = chart_workbook(&model).unwrap();
    let view = read_view(Format::Xlsx, &bytes, &ReadOptions::default()).unwrap();
    assert!(view.contains("B1 \"Rev\""), "{view}");
    assert!(view.contains("row 3  A3 \"Q2\" | B3 12"), "{view}");
}

#[test]
fn series_lengths_must_match_the_categories() {
    let error = parse(
        &json!({ "type": "line", "categories": ["a", "b"], "series": [{ "values": [1] }] }),
        "chart",
    )
    .unwrap_err()
    .to_string();
    assert!(error.contains("1 values but 2 categories"), "{error}");
}
