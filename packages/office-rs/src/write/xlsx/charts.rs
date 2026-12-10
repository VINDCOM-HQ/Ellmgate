use rust_xlsxwriter::{
    Chart, ChartDataLabel, ChartFormat, ChartLegendPosition, ChartLine, ChartSolidFill, ChartType,
    Worksheet,
};

use crate::error::Result;
use crate::write::invalid;
use crate::write::theme::{Palette, parse_colour};
use crate::write::xlsx::address::{self, Pos};
use crate::write::xlsx::spec::ChartSpec;

const CHART_TYPES: &str = "column, bar, line, area, pie, doughnut, scatter, radar, stackedColumn, stackedBar, stackedArea, stackedLine, percentColumn, percentBar";

fn chart_type(name: &str) -> Option<ChartType> {
    Some(
        match name
            .to_ascii_lowercase()
            .replace(['-', '_', ' '], "")
            .as_str()
        {
            "column" => ChartType::Column,
            "bar" => ChartType::Bar,
            "line" => ChartType::Line,
            "area" => ChartType::Area,
            "pie" => ChartType::Pie,
            "doughnut" | "donut" => ChartType::Doughnut,
            "scatter" => ChartType::Scatter,
            "radar" => ChartType::Radar,
            "stackedcolumn" | "columnstacked" => ChartType::ColumnStacked,
            "stackedbar" | "barstacked" => ChartType::BarStacked,
            "stackedarea" | "areastacked" => ChartType::AreaStacked,
            "stackedline" | "linestacked" => ChartType::LineStacked,
            "percentcolumn" | "columnpercentstacked" => ChartType::ColumnPercentStacked,
            "percentbar" | "barpercentstacked" => ChartType::BarPercentStacked,
            _ => return None,
        },
    )
}

fn sheet_range<'a>(
    text: &str,
    current: &'a str,
    sheets: &'a [&'a str],
    at: &str,
) -> Result<(&'a str, u32, u16, u32, u16)> {
    let (named, cells) = address::split_sheet(text);
    let sheet = match named {
        Some(name) => sheets
            .iter()
            .find(|candidate| candidate.eq_ignore_ascii_case(&name))
            .copied()
            .ok_or_else(|| {
                invalid(format!(
                    "{at}: there is no sheet named \"{name}\" for {text}"
                ))
            })?,
        None => current,
    };
    let area = address::area(cells)
        .ok_or_else(|| invalid(format!("{at}: \"{text}\" is not a range such as B2:B13")))?;
    Ok((
        sheet,
        area.first.row,
        area.first.col,
        area.last.row,
        area.last.col,
    ))
}

fn line_like(kind: ChartType) -> bool {
    matches!(
        kind,
        ChartType::Line | ChartType::LineStacked | ChartType::Scatter | ChartType::Radar
    )
}

pub(super) struct ChartContext<'a> {
    pub sheet: &'a str,
    pub sheets: &'a [&'a str],
    pub palette: &'a Palette,
    pub default_anchor: Pos,
}

pub(super) fn add(
    worksheet: &mut Worksheet,
    spec: &ChartSpec,
    index: usize,
    context: &ChartContext<'_>,
) -> Result<()> {
    let at = format!("{} chart {}", context.sheet, index + 1);
    let kind = chart_type(&spec.kind).ok_or_else(|| {
        invalid(format!(
            "{at}: \"{}\" is not a chart type; use {CHART_TYPES}",
            spec.kind
        ))
    })?;
    if spec.series.is_empty() {
        return Err(invalid(format!("{at}: a chart needs at least one series")));
    }
    let mut chart = Chart::new(kind);
    for (number, series_spec) in spec.series.iter().enumerate() {
        let values = sheet_range(&series_spec.values, context.sheet, context.sheets, &at)?;
        let colour = match series_spec.colour.as_deref() {
            Some(text) => parse_colour(text)
                .ok_or_else(|| invalid(format!("{at}: \"{text}\" is not a colour")))?,
            None => context.palette.series[number % context.palette.series.len()],
        };
        let series = chart.add_series().set_values(values);
        if let Some(categories) = &spec.categories {
            series.set_categories(sheet_range(categories, context.sheet, context.sheets, &at)?);
        }
        if let Some(name) = &series_spec.name {
            series.set_name(name);
        }
        if !matches!(kind, ChartType::Pie | ChartType::Doughnut) {
            let mut format = ChartFormat::new();
            if line_like(kind) {
                let mut line = ChartLine::new();
                line.set_color(colour).set_width(2.25);
                format.set_line(&line);
            } else {
                let mut fill = ChartSolidFill::new();
                fill.set_color(colour);
                format.set_solid_fill(&fill);
            }
            series.set_format(&mut format);
        }
        if spec.data_labels {
            let mut label = ChartDataLabel::new();
            label.show_value();
            series.set_data_label(&label);
        }
    }
    if let Some(title) = &spec.title {
        chart.title().set_name(title);
    }
    if let Some(name) = &spec.x_axis {
        chart.x_axis().set_name(name);
    }
    if let Some(name) = &spec.y_axis {
        chart.y_axis().set_name(name);
    }
    if let Some(code) = &spec.number_format {
        chart.y_axis().set_num_format(code);
    }
    let single = spec.series.len() == 1 && !matches!(kind, ChartType::Pie | ChartType::Doughnut);
    match spec.legend.as_deref() {
        Some("none") => {
            chart.legend().set_hidden();
        }
        Some(position) => {
            let place = match position {
                "top" => ChartLegendPosition::Top,
                "right" => ChartLegendPosition::Right,
                "left" => ChartLegendPosition::Left,
                "bottom" => ChartLegendPosition::Bottom,
                other => {
                    return Err(invalid(format!(
                        "{at}: legend \"{other}\" is not one of top, right, bottom, left, none"
                    )));
                }
            };
            chart.legend().set_position(place);
        }
        None if single => {
            chart.legend().set_hidden();
        }
        None => {
            chart.legend().set_position(ChartLegendPosition::Bottom);
        }
    }
    chart.set_width(spec.width.unwrap_or(576).clamp(160, 2400));
    chart.set_height(spec.height.unwrap_or(320).clamp(120, 1600));
    let anchor = match &spec.anchor {
        Some(text) => address::pos(text)
            .ok_or_else(|| invalid(format!("{at}: anchor \"{text}\" is not a cell such as E2")))?,
        None => Pos {
            row: context.default_anchor.row + u32::try_from(index).unwrap_or(0) * 18,
            col: context.default_anchor.col,
        },
    };
    worksheet
        .insert_chart(anchor.row, anchor.col, &chart)
        .map_err(|error| invalid(format!("{at}: the chart could not be placed: {error}")))?;
    Ok(())
}
