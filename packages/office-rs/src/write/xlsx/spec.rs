use std::collections::BTreeMap;

use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct WorkbookSpec {
    #[serde(default, rename = "format")]
    pub _format: Option<String>,
    #[serde(default, rename = "mode")]
    pub _mode: Option<String>,
    #[serde(default)]
    pub theme: Option<String>,
    #[serde(default)]
    pub properties: Option<PropertiesSpec>,
    pub sheets: Vec<SheetSpec>,
    #[serde(default)]
    pub names: BTreeMap<String, String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct PropertiesSpec {
    pub title: Option<String>,
    pub subject: Option<String>,
    pub author: Option<String>,
    pub manager: Option<String>,
    pub company: Option<String>,
    pub category: Option<String>,
    pub keywords: Option<String>,
    pub comments: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct SheetSpec {
    pub name: String,
    #[serde(default, alias = "data")]
    pub rows: Vec<Vec<Value>>,
    #[serde(default)]
    pub start: Option<String>,
    #[serde(default)]
    pub header: Option<bool>,
    #[serde(default)]
    pub cells: BTreeMap<String, Value>,
    #[serde(default)]
    pub columns: Vec<ColumnSpec>,
    #[serde(default)]
    pub freeze: Option<String>,
    #[serde(default)]
    pub merges: Vec<String>,
    #[serde(default)]
    pub autofilter: Option<String>,
    #[serde(default)]
    pub tables: Vec<TableSpec>,
    #[serde(default)]
    pub conditional_formats: Vec<ConditionalSpec>,
    #[serde(default)]
    pub validations: Vec<ValidationSpec>,
    #[serde(default)]
    pub charts: Vec<ChartSpec>,
    #[serde(default)]
    pub notes: BTreeMap<String, String>,
    #[serde(default, alias = "tabColor")]
    pub tab_colour: Option<String>,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub landscape: bool,
    #[serde(default)]
    pub fit_to_width: bool,
    #[serde(default)]
    pub gridlines: Option<bool>,
    #[serde(default)]
    pub zoom: Option<u16>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ColumnSpec {
    #[serde(default)]
    pub width: Option<f64>,
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub style: Option<Value>,
    #[serde(default)]
    pub hidden: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct TableSpec {
    pub range: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub style: Option<String>,
    #[serde(default)]
    pub totals: BTreeMap<String, String>,
    #[serde(default)]
    pub banded: Option<bool>,
    #[serde(default)]
    pub filter: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ConditionalSpec {
    pub range: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub operator: Option<String>,
    #[serde(default)]
    pub value: Option<Value>,
    #[serde(default)]
    pub value2: Option<Value>,
    #[serde(default)]
    pub style: Option<Value>,
    #[serde(default, alias = "color")]
    pub colour: Option<String>,
    #[serde(default, alias = "colors")]
    pub colours: Vec<String>,
    #[serde(default)]
    pub rank: Option<u16>,
    #[serde(default)]
    pub percent: bool,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub formula: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Bounds {
    #[serde(default)]
    pub min: Option<f64>,
    #[serde(default)]
    pub max: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ValidationSpec {
    pub range: String,
    #[serde(default)]
    pub list: Vec<String>,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub whole: Option<Bounds>,
    #[serde(default)]
    pub decimal: Option<Bounds>,
    #[serde(default)]
    pub text_length: Option<Bounds>,
    #[serde(default)]
    pub prompt: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub allow_blank: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct SeriesSpec {
    #[serde(default)]
    pub name: Option<String>,
    pub values: String,
    #[serde(default, alias = "color")]
    pub colour: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ChartSpec {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub categories: Option<String>,
    pub series: Vec<SeriesSpec>,
    #[serde(default)]
    pub anchor: Option<String>,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
    #[serde(default)]
    pub x_axis: Option<String>,
    #[serde(default)]
    pub y_axis: Option<String>,
    #[serde(default)]
    pub legend: Option<String>,
    #[serde(default)]
    pub data_labels: bool,
    #[serde(default)]
    pub number_format: Option<String>,
}
