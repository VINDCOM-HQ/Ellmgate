pub(crate) mod ooxml;

use serde_json::{Map, Value};

use crate::error::Result;
use crate::write::invalid;
use crate::write::theme::parse_colour;

pub(crate) const CHART_TYPES: &str = "column, bar, line, area, pie, doughnut, scatter, stackedColumn, stackedBar, stackedArea, percentColumn";
const CHART_KEYS: [&str; 10] = [
    "type",
    "title",
    "categories",
    "series",
    "xAxis",
    "yAxis",
    "legend",
    "dataLabels",
    "numberFormat",
    "colours",
];
const MAX_POINTS: usize = 2_000;
const MAX_SERIES: usize = 24;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ChartKind {
    Column,
    Bar,
    Line,
    Area,
    Pie,
    Doughnut,
    Scatter,
    StackedColumn,
    StackedBar,
    StackedArea,
    PercentColumn,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Legend {
    Auto,
    None,
    Top,
    Right,
    Bottom,
    Left,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Series {
    pub name: String,
    pub values: Vec<f64>,
    pub colour: Option<u32>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Chart {
    pub kind: ChartKind,
    pub title: Option<String>,
    pub categories: Vec<String>,
    pub series: Vec<Series>,
    pub x_axis: Option<String>,
    pub y_axis: Option<String>,
    pub legend: Legend,
    pub data_labels: bool,
    pub number_format: Option<String>,
}

impl Chart {
    pub(crate) fn is_round(&self) -> bool {
        matches!(self.kind, ChartKind::Pie | ChartKind::Doughnut)
    }

    pub(crate) fn shows_legend(&self) -> bool {
        match self.legend {
            Legend::Auto => self.series.len() > 1 || self.is_round(),
            Legend::None => false,
            _ => true,
        }
    }
}

fn kind_named(name: &str) -> Option<ChartKind> {
    Some(
        match name
            .to_ascii_lowercase()
            .replace(['-', '_', ' '], "")
            .as_str()
        {
            "column" => ChartKind::Column,
            "bar" => ChartKind::Bar,
            "line" => ChartKind::Line,
            "area" => ChartKind::Area,
            "pie" => ChartKind::Pie,
            "doughnut" | "donut" => ChartKind::Doughnut,
            "scatter" => ChartKind::Scatter,
            "stackedcolumn" | "columnstacked" => ChartKind::StackedColumn,
            "stackedbar" | "barstacked" => ChartKind::StackedBar,
            "stackedarea" | "areastacked" => ChartKind::StackedArea,
            "percentcolumn" | "columnpercentstacked" => ChartKind::PercentColumn,
            _ => return None,
        },
    )
}

fn text_field(object: &Map<String, Value>, key: &str, at: &str) -> Result<Option<String>> {
    match object.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => Ok(Some(text.clone())),
        Some(_) => Err(invalid(format!("{at}.{key}: must be text"))),
    }
}

fn label(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Number(number) => number.to_string(),
        Value::Bool(flag) => flag.to_string(),
        _ => String::new(),
    }
}

fn series_of(object: &Map<String, Value>, at: &str, points: usize) -> Result<Vec<Series>> {
    let items = object
        .get("series")
        .and_then(Value::as_array)
        .ok_or_else(|| invalid(format!("{at}.series: a chart needs series, such as [{{\"name\": \"Revenue\", \"values\": [1, 2, 3]}}]")))?;
    if items.is_empty() || items.len() > MAX_SERIES {
        return Err(invalid(format!(
            "{at}.series: give between 1 and {MAX_SERIES} series"
        )));
    }
    items
        .iter()
        .enumerate()
        .map(|(index, item)| {
            let place = format!("{at}.series[{index}]");
            let series = item.as_object().ok_or_else(|| {
                invalid(format!(
                    "{place}: a series is an object with name and values"
                ))
            })?;
            if let Some(unknown) = series
                .keys()
                .find(|key| !["name", "values", "colour", "color"].contains(&key.as_str()))
            {
                return Err(invalid(format!(
                    "{place}: unknown field \"{unknown}\"; use name, values, colour"
                )));
            }
            let values = series
                .get("values")
                .and_then(Value::as_array)
                .ok_or_else(|| invalid(format!("{place}.values: give the numbers as an array")))?
                .iter()
                .map(|value| match value {
                    Value::Number(number) => number
                        .as_f64()
                        .filter(|number| number.is_finite())
                        .ok_or(()),
                    Value::Null => Ok(f64::NAN),
                    _ => Err(()),
                })
                .collect::<std::result::Result<Vec<f64>, ()>>()
                .map_err(|()| {
                    invalid(format!(
                        "{place}.values: every value must be a number (or null for a gap)"
                    ))
                })?;
            if points > 0 && values.len() != points {
                return Err(invalid(format!(
                    "{place}.values: there are {} values but {points} categories",
                    values.len()
                )));
            }
            let colour = match series
                .get("colour")
                .or_else(|| series.get("color"))
                .and_then(Value::as_str)
            {
                Some(text) => Some(parse_colour(text).ok_or_else(|| {
                    invalid(format!("{place}.colour: \"{text}\" is not a colour"))
                })?),
                None => None,
            };
            Ok(Series {
                name: series
                    .get("name")
                    .map(label)
                    .unwrap_or_else(|| format!("Series {}", index + 1)),
                values,
                colour,
            })
        })
        .collect()
}

pub(crate) fn parse(value: &Value, at: &str) -> Result<Chart> {
    let object = value.as_object().ok_or_else(|| {
        invalid(format!(
            "{at}: a chart is an object with type, categories and series"
        ))
    })?;
    if let Some(unknown) = object
        .keys()
        .find(|key| !CHART_KEYS.contains(&key.as_str()) && key.as_str() != "color")
    {
        return Err(invalid(format!(
            "{at}: unknown chart field \"{unknown}\"; use {}",
            CHART_KEYS.join(", ")
        )));
    }
    let kind_name = text_field(object, "type", at)?.unwrap_or_else(|| String::from("column"));
    let kind = kind_named(&kind_name).ok_or_else(|| {
        invalid(format!(
            "{at}.type: \"{kind_name}\" is not a chart type; use {CHART_TYPES}"
        ))
    })?;
    let categories: Vec<String> = object
        .get("categories")
        .and_then(Value::as_array)
        .map(|items| items.iter().map(label).collect())
        .unwrap_or_default();
    if categories.len() > MAX_POINTS {
        return Err(invalid(format!(
            "{at}.categories: at most {MAX_POINTS} points"
        )));
    }
    let series = series_of(object, at, categories.len())?;
    if categories.is_empty() && series.iter().any(|series| series.values.len() > MAX_POINTS) {
        return Err(invalid(format!("{at}.series: at most {MAX_POINTS} points")));
    }
    let legend = match text_field(object, "legend", at)?.as_deref() {
        None => Legend::Auto,
        Some("none") => Legend::None,
        Some("top") => Legend::Top,
        Some("right") => Legend::Right,
        Some("bottom") => Legend::Bottom,
        Some("left") => Legend::Left,
        Some(other) => {
            return Err(invalid(format!(
                "{at}.legend: \"{other}\" is not one of top, right, bottom, left, none"
            )));
        }
    };
    Ok(Chart {
        kind,
        title: text_field(object, "title", at)?,
        categories,
        series,
        x_axis: text_field(object, "xAxis", at)?,
        y_axis: text_field(object, "yAxis", at)?,
        legend,
        data_labels: object
            .get("dataLabels")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        number_format: text_field(object, "numberFormat", at)?,
    })
}
