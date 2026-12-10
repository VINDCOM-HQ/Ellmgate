use rust_xlsxwriter::{Format, Workbook};

use crate::chart::{Chart, ChartKind, Legend, Series};
use crate::error::Result;
use crate::read::range::column_name;
use crate::write::invalid;
use crate::write::theme::Palette;
use crate::xml::escape;

const NS: &str = r#"xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships""#;
const CATEGORY_AXIS: u32 = 50_010;
const VALUE_AXIS: u32 = 50_020;
const GRID_GREY: &str = "D9D9D9";
const LABEL_GREY: &str = "595959";

fn hex(colour: u32) -> String {
    format!("{colour:06X}")
}

fn series_colour(chart: &Chart, palette: &Palette, index: usize) -> u32 {
    chart.series[index]
        .colour
        .unwrap_or(palette.series[index % palette.series.len()])
}

fn rich_text(text: &str, size: u32, bold: bool) -> String {
    let weight = if bold { r#" b="1""# } else { r#" b="0""# };
    format!(
        r#"<c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="{size}"{weight}/></a:pPr><a:r><a:rPr lang="en-AU" sz="{size}"{weight}/><a:t>{}</a:t></a:r></a:p></c:rich></c:tx>"#,
        escape(text)
    )
}

fn title(text: &str, size: u32) -> String {
    format!(
        r#"<c:title>{}<c:overlay val="0"/></c:title>"#,
        rich_text(text, size, true)
    )
}

fn last_row(chart: &Chart) -> usize {
    chart.categories.len().max(
        chart
            .series
            .iter()
            .map(|series| series.values.len())
            .max()
            .unwrap_or(0),
    ) + 1
}

fn category_ref(chart: &Chart) -> String {
    let rows = last_row(chart);
    let points: String = (0..rows - 1)
        .map(|index| {
            let label = chart
                .categories
                .get(index)
                .cloned()
                .unwrap_or_else(|| (index + 1).to_string());
            format!(
                r#"<c:pt idx="{index}"><c:v>{}</c:v></c:pt>"#,
                escape(&label)
            )
        })
        .collect();
    format!(
        r#"<c:strRef><c:f>Sheet1!$A$2:$A${rows}</c:f><c:strCache><c:ptCount val="{}"/>{points}</c:strCache></c:strRef>"#,
        rows - 1
    )
}

fn number_cache(values: &[f64], format_code: &str) -> String {
    let points: String = values
        .iter()
        .enumerate()
        .filter(|(_, value)| value.is_finite())
        .map(|(index, value)| format!(r#"<c:pt idx="{index}"><c:v>{value}</c:v></c:pt>"#))
        .collect();
    format!(
        r#"<c:numCache><c:formatCode>{}</c:formatCode><c:ptCount val="{}"/>{points}</c:numCache>"#,
        escape(format_code),
        values.len()
    )
}

fn value_ref(chart: &Chart, index: usize, series: &Series) -> String {
    let column = column_name(u32::try_from(index).unwrap_or(0) + 2);
    let rows = last_row(chart);
    format!(
        r#"<c:numRef><c:f>Sheet1!${column}$2:${column}${rows}</c:f>{}</c:numRef>"#,
        number_cache(
            &series.values,
            chart.number_format.as_deref().unwrap_or("General")
        )
    )
}

fn series_name(index: usize, series: &Series) -> String {
    let column = column_name(u32::try_from(index).unwrap_or(0) + 2);
    format!(
        r#"<c:tx><c:strRef><c:f>Sheet1!${column}$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>{}</c:v></c:pt></c:strCache></c:strRef></c:tx>"#,
        escape(&series.name)
    )
}

fn labels(chart: &Chart) -> String {
    if !chart.data_labels && !chart.is_round() {
        return String::new();
    }
    let (value, percent) = if chart.is_round() {
        ("0", "1")
    } else {
        ("1", "0")
    };
    let number = chart
        .number_format
        .as_deref()
        .filter(|_| !chart.is_round())
        .map(|code| {
            format!(
                r#"<c:numFmt formatCode="{}" sourceLinked="0"/>"#,
                escape(code)
            )
        })
        .unwrap_or_default();
    let position = if chart.kind == ChartKind::Pie {
        r#"<c:dLblPos val="outEnd"/>"#
    } else {
        ""
    };
    format!(
        r#"<c:dLbls>{number}<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>{position}<c:showLegendKey val="0"/><c:showVal val="{value}"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="{percent}"/><c:showBubbleSize val="0"/></c:dLbls>"#
    )
}

fn fill(colour: u32) -> String {
    format!(
        r#"<c:spPr><a:solidFill><a:srgbClr val="{}"/></a:solidFill></c:spPr>"#,
        hex(colour)
    )
}

fn line(colour: u32) -> String {
    format!(
        r#"<c:spPr><a:ln w="28575" cap="rnd"><a:solidFill><a:srgbClr val="{}"/></a:solidFill><a:round/></a:ln></c:spPr>"#,
        hex(colour)
    )
}

fn series_xml(chart: &Chart, palette: &Palette) -> String {
    chart
        .series
        .iter()
        .enumerate()
        .map(|(index, series)| {
            let colour = series_colour(chart, palette, index);
            let head = format!(r#"<c:idx val="{index}"/><c:order val="{index}"/>{}"#, series_name(index, series));
            let values = value_ref(chart, index, series);
            let category = category_ref(chart);
            match chart.kind {
                ChartKind::Line => format!(
                    r#"<c:ser>{head}{}<c:marker><c:symbol val="circle"/><c:size val="5"/>{}</c:marker>{}<c:cat>{category}</c:cat><c:val>{values}</c:val><c:smooth val="0"/></c:ser>"#,
                    line(colour),
                    fill(colour),
                    labels(chart)
                ),
                ChartKind::Scatter => {
                    let rows = last_row(chart);
                    let xs: Vec<f64> = (0..rows - 1)
                        .map(|point| {
                            chart
                                .categories
                                .get(point)
                                .and_then(|label| label.parse::<f64>().ok())
                                .unwrap_or((point + 1) as f64)
                        })
                        .collect();
                    format!(
                        r#"<c:ser>{head}<c:spPr><a:ln w="19050"><a:noFill/></a:ln></c:spPr><c:marker><c:symbol val="circle"/><c:size val="6"/>{}</c:marker>{}<c:xVal><c:numRef><c:f>Sheet1!$A$2:$A${rows}</c:f>{}</c:numRef></c:xVal><c:yVal>{values}</c:yVal><c:smooth val="0"/></c:ser>"#,
                        fill(colour),
                        labels(chart),
                        number_cache(&xs, "General")
                    )
                }
                ChartKind::Pie | ChartKind::Doughnut => {
                    let points: String = (0..series.values.len())
                        .map(|point| {
                            let point_colour = palette.series[point % palette.series.len()];
                            format!(
                                r#"<c:dPt><c:idx val="{point}"/><c:bubble3D val="0"/><c:spPr><a:solidFill><a:srgbClr val="{}"/></a:solidFill><a:ln w="12700"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:ln></c:spPr></c:dPt>"#,
                                hex(point_colour)
                            )
                        })
                        .collect();
                    format!(
                        r#"<c:ser>{head}{points}{}<c:cat>{category}</c:cat><c:val>{values}</c:val></c:ser>"#,
                        labels(chart)
                    )
                }
                ChartKind::Area | ChartKind::StackedArea => format!(
                    r#"<c:ser>{head}{}{}<c:cat>{category}</c:cat><c:val>{values}</c:val></c:ser>"#,
                    fill(colour),
                    labels(chart)
                ),
                _ => format!(
                    r#"<c:ser>{head}{}<c:invertIfNegative val="0"/>{}<c:cat>{category}</c:cat><c:val>{values}</c:val></c:ser>"#,
                    fill(colour),
                    labels(chart)
                ),
            }
        })
        .collect()
}

fn axis_title(text: Option<&String>) -> String {
    text.map(|text| title(text, 1000)).unwrap_or_default()
}

fn axes(chart: &Chart, horizontal_bars: bool) -> String {
    let (category_position, value_position) = if horizontal_bars {
        ("l", "b")
    } else {
        ("b", "l")
    };
    let grid = format!(
        r#"<c:majorGridlines><c:spPr><a:ln w="6350"><a:solidFill><a:srgbClr val="{GRID_GREY}"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>"#
    );
    let value_format = chart
        .number_format
        .as_deref()
        .map(|code| {
            format!(
                r#"<c:numFmt formatCode="{}" sourceLinked="0"/>"#,
                escape(code)
            )
        })
        .unwrap_or_else(|| String::from(r#"<c:numFmt formatCode="General" sourceLinked="1"/>"#));
    let axis_line = format!(
        r#"<c:spPr><a:ln w="9525"><a:solidFill><a:srgbClr val="{GRID_GREY}"/></a:solidFill></a:ln></c:spPr>"#
    );
    let first = if chart.kind == ChartKind::Scatter {
        format!(
            r#"<c:valAx><c:axId val="{CATEGORY_AXIS}"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/>{}<c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="out"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>{axis_line}<c:crossAx val="{VALUE_AXIS}"/><c:crosses val="autoZero"/><c:crossBetween val="midCat"/></c:valAx>"#,
            axis_title(chart.x_axis.as_ref())
        )
    } else {
        format!(
            r#"<c:catAx><c:axId val="{CATEGORY_AXIS}"/><c:scaling><c:orientation val="{}"/></c:scaling><c:delete val="0"/><c:axPos val="{category_position}"/>{}<c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/>{axis_line}<c:crossAx val="{VALUE_AXIS}"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>"#,
            if horizontal_bars { "maxMin" } else { "minMax" },
            axis_title(chart.x_axis.as_ref())
        )
    };
    let crossing = if horizontal_bars {
        r#"<c:crosses val="max"/>"#
    } else {
        r#"<c:crosses val="autoZero"/>"#
    };
    let between = if matches!(chart.kind, ChartKind::Line | ChartKind::Scatter) {
        "midCat"
    } else {
        "between"
    };
    format!(
        r#"{first}<c:valAx><c:axId val="{VALUE_AXIS}"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="{value_position}"/>{grid}{}{value_format}<c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr><c:crossAx val="{CATEGORY_AXIS}"/>{crossing}<c:crossBetween val="{between}"/></c:valAx>"#,
        axis_title(chart.y_axis.as_ref())
    )
}

fn plot(chart: &Chart, palette: &Palette) -> String {
    let series = series_xml(chart, palette);
    let ids = format!(r#"<c:axId val="{CATEGORY_AXIS}"/><c:axId val="{VALUE_AXIS}"/>"#);
    let bar = |direction: &str, grouping: &str| {
        let overlap = if grouping == "clustered" {
            r#"<c:overlap val="-10"/>"#
        } else {
            r#"<c:overlap val="100"/>"#
        };
        format!(
            r#"<c:barChart><c:barDir val="{direction}"/><c:grouping val="{grouping}"/><c:varyColors val="0"/>{series}<c:gapWidth val="80"/>{overlap}{ids}</c:barChart>{}"#,
            axes(chart, direction == "bar")
        )
    };
    match chart.kind {
        ChartKind::Column => bar("col", "clustered"),
        ChartKind::Bar => bar("bar", "clustered"),
        ChartKind::StackedColumn => bar("col", "stacked"),
        ChartKind::StackedBar => bar("bar", "stacked"),
        ChartKind::PercentColumn => bar("col", "percentStacked"),
        ChartKind::Line => format!(
            r#"<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>{series}<c:marker val="1"/>{ids}</c:lineChart>{}"#,
            axes(chart, false)
        ),
        ChartKind::Area | ChartKind::StackedArea => format!(
            r#"<c:areaChart><c:grouping val="{}"/><c:varyColors val="0"/>{series}{ids}</c:areaChart>{}"#,
            if chart.kind == ChartKind::Area {
                "standard"
            } else {
                "stacked"
            },
            axes(chart, false)
        ),
        ChartKind::Scatter => format!(
            r#"<c:scatterChart><c:scatterStyle val="lineMarker"/><c:varyColors val="0"/>{series}{ids}</c:scatterChart>{}"#,
            axes(chart, false)
        ),
        ChartKind::Pie => format!(
            r#"<c:pieChart><c:varyColors val="1"/>{series}<c:firstSliceAng val="0"/></c:pieChart>"#
        ),
        ChartKind::Doughnut => format!(
            r#"<c:doughnutChart><c:varyColors val="1"/>{series}<c:firstSliceAng val="0"/><c:holeSize val="55"/></c:doughnutChart>"#
        ),
    }
}

fn legend(chart: &Chart) -> String {
    if !chart.shows_legend() {
        return String::new();
    }
    let position = match chart.legend {
        Legend::Top => "t",
        Legend::Right => "r",
        Legend::Left => "l",
        _ => "b",
    };
    format!(r#"<c:legend><c:legendPos val="{position}"/><c:overlay val="0"/></c:legend>"#)
}

pub(crate) fn chart_space(chart: &Chart, palette: &Palette, font: &str) -> String {
    let heading = chart
        .title
        .as_deref()
        .map(|text| format!(r#"{}<c:autoTitleDeleted val="0"/>"#, title(text, 1400)))
        .unwrap_or_else(|| String::from(r#"<c:autoTitleDeleted val="1"/>"#));
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace {NS}><c:date1904 val="0"/><c:lang val="en-AU"/><c:roundedCorners val="0"/><c:chart>{heading}<c:plotArea><c:layout/>{}</c:plotArea>{}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr><c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1000"><a:solidFill><a:srgbClr val="{LABEL_GREY}"/></a:solidFill><a:latin typeface="{}"/></a:defRPr></a:pPr><a:endParaRPr lang="en-AU"/></a:p></c:txPr><c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>"#,
        plot(chart, palette),
        legend(chart),
        escape(font)
    )
}

pub(crate) fn chart_workbook(chart: &Chart) -> Result<Vec<u8>> {
    let mut workbook = Workbook::new();
    let sheet = workbook.add_worksheet();
    let failed = |error: rust_xlsxwriter::XlsxError| {
        invalid(format!("the chart data could not be written: {error}"))
    };
    sheet.set_name("Sheet1").map_err(failed)?;
    let bold = Format::new().set_bold();
    for (index, series) in chart.series.iter().enumerate() {
        let column = u16::try_from(index + 1).map_err(|_| invalid("too many chart series"))?;
        sheet
            .write_string_with_format(0, column, &series.name, &bold)
            .map_err(failed)?;
        for (row, value) in series.values.iter().enumerate() {
            if value.is_finite() {
                let row = u32::try_from(row + 1).map_err(|_| invalid("too many chart points"))?;
                sheet.write_number(row, column, *value).map_err(failed)?;
            }
        }
    }
    for row in 0..last_row(chart) - 1 {
        let label = chart
            .categories
            .get(row)
            .cloned()
            .unwrap_or_else(|| (row + 1).to_string());
        let at = u32::try_from(row + 1).map_err(|_| invalid("too many chart points"))?;
        sheet.write_string(at, 0, &label).map_err(failed)?;
    }
    sheet.autofit();
    workbook.save_to_buffer().map_err(failed)
}

#[cfg(test)]
#[path = "ooxml_tests.rs"]
mod tests;
