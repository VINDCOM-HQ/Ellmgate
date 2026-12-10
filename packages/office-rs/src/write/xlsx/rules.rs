use rust_xlsxwriter::{
    ConditionalFormat2ColorScale, ConditionalFormat3ColorScale, ConditionalFormatAverage,
    ConditionalFormatAverageRule, ConditionalFormatCell, ConditionalFormatCellRule,
    ConditionalFormatDataBar, ConditionalFormatDuplicate, ConditionalFormatFormula,
    ConditionalFormatText, ConditionalFormatTextRule, ConditionalFormatTop,
    ConditionalFormatTopRule, ConditionalFormatValue, DataValidation, DataValidationRule, Format,
    Formula, IntoDataValidationValue, Worksheet,
};
use serde_json::Value;

use crate::error::{OfficeError, Result};
use crate::write::invalid;
use crate::write::theme::{Palette, parse_colour};
use crate::write::xlsx::address::{self, Area};
use crate::write::xlsx::formula;
use crate::write::xlsx::spec::{Bounds, ConditionalSpec, ValidationSpec};
use crate::write::xlsx::style;

const RULE_TYPES: &str = "dataBar, colourScale, cellValue, top, bottom, duplicates, unique, textContains, aboveAverage, belowAverage or formula";

fn area_of(sheet: &str, range: &str, what: &str) -> Result<Area> {
    address::area(range).ok_or_else(|| {
        invalid(format!(
            "{sheet}: {what} range \"{range}\" is not a range such as B2:B40"
        ))
    })
}

fn rule_format(spec: &ConditionalSpec, palette: &Palette, at: &str) -> Result<Format> {
    match &spec.style {
        Some(style_value) => style::apply(Format::new(), style_value, palette, at),
        None => Ok(Format::new()
            .set_background_color(palette.light)
            .set_font_color(palette.primary)),
    }
}

fn value_of(value: Option<&Value>, at: &str) -> Result<ConditionalFormatValue> {
    match value {
        Some(Value::Number(number)) => Ok(number.as_f64().unwrap_or(0.0).into()),
        Some(Value::String(text)) if text.starts_with('=') => {
            formula::check(text.trim_start_matches('='), at)?;
            Ok(Formula::new(text).into())
        }
        Some(Value::String(text)) => Ok(format!("\"{}\"", text.replace('"', "\"\"")).into()),
        _ => Err(invalid(format!(
            "{at}: a cellValue rule needs value (a number, text, or a formula starting with =)"
        ))),
    }
}

fn cell_rule(
    spec: &ConditionalSpec,
    at: &str,
) -> Result<ConditionalFormatCellRule<ConditionalFormatValue>> {
    let operator = spec.operator.as_deref().unwrap_or(">");
    let first = value_of(spec.value.as_ref(), at)?;
    Ok(match operator {
        ">" | "greaterThan" => ConditionalFormatCellRule::GreaterThan(first),
        ">=" | "greaterThanOrEqual" => ConditionalFormatCellRule::GreaterThanOrEqualTo(first),
        "<" | "lessThan" => ConditionalFormatCellRule::LessThan(first),
        "<=" | "lessThanOrEqual" => ConditionalFormatCellRule::LessThanOrEqualTo(first),
        "=" | "==" | "equal" => ConditionalFormatCellRule::EqualTo(first),
        "<>" | "!=" | "notEqual" => ConditionalFormatCellRule::NotEqualTo(first),
        "between" => ConditionalFormatCellRule::Between(first, value_of(spec.value2.as_ref(), at)?),
        "notBetween" => {
            ConditionalFormatCellRule::NotBetween(first, value_of(spec.value2.as_ref(), at)?)
        }
        other => {
            return Err(invalid(format!(
                "{at}: operator \"{other}\" is not one of >, >=, <, <=, =, <>, between, notBetween"
            )));
        }
    })
}

fn colour_or(text: Option<&str>, fallback: u32, at: &str) -> Result<u32> {
    match text {
        Some(text) => parse_colour(text)
            .ok_or_else(|| invalid(format!("{at}: \"{text}\" is not a colour such as #63BE7B"))),
        None => Ok(fallback),
    }
}

fn added(
    result: std::result::Result<&mut Worksheet, rust_xlsxwriter::XlsxError>,
    at: &str,
) -> Result<()> {
    result
        .map(|_| ())
        .map_err(|error| invalid(format!("{at}: the rule could not be added: {error}")))
}

pub(super) fn conditional(
    worksheet: &mut Worksheet,
    sheet: &str,
    spec: &ConditionalSpec,
    palette: &Palette,
) -> Result<()> {
    let area = area_of(sheet, &spec.range, "conditional format")?;
    let at = format!("{sheet}!{}", address::area_text(area));
    let (r1, c1, r2, c2) = (area.first.row, area.first.col, area.last.row, area.last.col);
    let kind = spec.kind.to_ascii_lowercase();
    match kind.as_str() {
        "databar" => {
            let colour = colour_or(spec.colour.as_deref(), palette.accent, &at)?;
            let rule = ConditionalFormatDataBar::new().set_fill_color(colour);
            added(worksheet.add_conditional_format(r1, c1, r2, c2, &rule), &at)
        }
        "colourscale" | "colorscale" => {
            let colours: Vec<u32> = spec
                .colours
                .iter()
                .map(|text| colour_or(Some(text), 0, &at))
                .collect::<Result<_>>()?;
            if colours.len() == 2 {
                let rule = ConditionalFormat2ColorScale::new()
                    .set_minimum_color(colours[0])
                    .set_maximum_color(colours[1]);
                added(worksheet.add_conditional_format(r1, c1, r2, c2, &rule), &at)
            } else {
                let [low, mid, high] = match colours.as_slice() {
                    [low, mid, high] => [*low, *mid, *high],
                    [] => [0xF8696B, 0xFFEB84, 0x63BE7B],
                    _ => {
                        return Err(invalid(format!(
                            "{at}: colourScale takes two or three colours, lowest first"
                        )));
                    }
                };
                let rule = ConditionalFormat3ColorScale::new()
                    .set_minimum_color(low)
                    .set_midpoint_color(mid)
                    .set_maximum_color(high);
                added(worksheet.add_conditional_format(r1, c1, r2, c2, &rule), &at)
            }
        }
        "cellvalue" => {
            let rule = ConditionalFormatCell::new()
                .set_rule(cell_rule(spec, &at)?)
                .set_format(rule_format(spec, palette, &at)?);
            added(worksheet.add_conditional_format(r1, c1, r2, c2, &rule), &at)
        }
        "top" | "bottom" => {
            let rank = spec.rank.unwrap_or(10).max(1);
            let rule = match (kind.as_str(), spec.percent) {
                ("top", false) => ConditionalFormatTopRule::Top(rank),
                ("top", true) => ConditionalFormatTopRule::TopPercent(rank),
                (_, false) => ConditionalFormatTopRule::Bottom(rank),
                (_, true) => ConditionalFormatTopRule::BottomPercent(rank),
            };
            let rule = ConditionalFormatTop::new()
                .set_rule(rule)
                .set_format(rule_format(spec, palette, &at)?);
            added(worksheet.add_conditional_format(r1, c1, r2, c2, &rule), &at)
        }
        "duplicates" | "unique" => {
            let base =
                ConditionalFormatDuplicate::new().set_format(rule_format(spec, palette, &at)?);
            let rule = if kind == "unique" {
                base.invert()
            } else {
                base
            };
            added(worksheet.add_conditional_format(r1, c1, r2, c2, &rule), &at)
        }
        "textcontains" => {
            let text = spec
                .text
                .clone()
                .ok_or_else(|| invalid(format!("{at}: textContains needs text")))?;
            let rule = ConditionalFormatText::new()
                .set_rule(ConditionalFormatTextRule::Contains(text))
                .set_format(rule_format(spec, palette, &at)?);
            added(worksheet.add_conditional_format(r1, c1, r2, c2, &rule), &at)
        }
        "aboveaverage" | "belowaverage" => {
            let which = if kind == "aboveaverage" {
                ConditionalFormatAverageRule::AboveAverage
            } else {
                ConditionalFormatAverageRule::BelowAverage
            };
            let rule = ConditionalFormatAverage::new()
                .set_rule(which)
                .set_format(rule_format(spec, palette, &at)?);
            added(worksheet.add_conditional_format(r1, c1, r2, c2, &rule), &at)
        }
        "formula" => {
            let text = spec
                .formula
                .clone()
                .ok_or_else(|| invalid(format!("{at}: a formula rule needs formula")))?;
            let bare = text.trim_start_matches('=');
            formula::check(bare, &at)?;
            let rule = ConditionalFormatFormula::new()
                .set_rule(format!("={bare}").as_str())
                .set_format(rule_format(spec, palette, &at)?);
            added(worksheet.add_conditional_format(r1, c1, r2, c2, &rule), &at)
        }
        other => Err(invalid(format!(
            "{at}: conditional format type \"{other}\" is not one of {RULE_TYPES}"
        ))),
    }
}

fn bounds_rule<T: Copy + IntoDataValidationValue>(
    bounds: &Bounds,
    convert: impl Fn(f64) -> T,
) -> Option<DataValidationRule<T>> {
    match (bounds.min, bounds.max) {
        (Some(min), Some(max)) => Some(DataValidationRule::Between(convert(min), convert(max))),
        (Some(min), None) => Some(DataValidationRule::GreaterThanOrEqualTo(convert(min))),
        (None, Some(max)) => Some(DataValidationRule::LessThanOrEqualTo(convert(max))),
        (None, None) => None,
    }
}

fn xlsx_error(at: &str) -> impl Fn(rust_xlsxwriter::XlsxError) -> OfficeError + '_ {
    move |error| invalid(format!("{at}: {error}"))
}

pub(super) fn validation(
    worksheet: &mut Worksheet,
    sheet: &str,
    spec: &ValidationSpec,
) -> Result<()> {
    let area = area_of(sheet, &spec.range, "validation")?;
    let at = format!("{sheet}!{}", address::area_text(area));
    let missing = || {
        invalid(format!(
            "{at}: a validation needs list, source, whole, decimal or textLength"
        ))
    };
    let mut rule = if !spec.list.is_empty() {
        DataValidation::new()
            .allow_list_strings(&spec.list)
            .map_err(xlsx_error(&at))?
    } else if let Some(source) = &spec.source {
        let bare = source.trim_start_matches('=');
        formula::check(bare, &at)?;
        DataValidation::new().allow_list_formula(Formula::new(format!("={bare}")))
    } else if let Some(bounds) = &spec.whole {
        let checked = bounds_rule(bounds, |value| value.round() as i32).ok_or_else(missing)?;
        DataValidation::new().allow_whole_number(checked)
    } else if let Some(bounds) = &spec.decimal {
        let checked = bounds_rule(bounds, |value| value).ok_or_else(missing)?;
        DataValidation::new().allow_decimal_number(checked)
    } else if let Some(bounds) = &spec.text_length {
        let checked =
            bounds_rule(bounds, |value| value.max(0.0).round() as u32).ok_or_else(missing)?;
        DataValidation::new().allow_text_length(checked)
    } else {
        return Err(missing());
    };
    if let Some(prompt) = &spec.prompt {
        rule = rule.set_input_message(prompt).map_err(xlsx_error(&at))?;
    }
    if let Some(message) = &spec.error {
        rule = rule.set_error_message(message).map_err(xlsx_error(&at))?;
    }
    rule = rule.ignore_blank(spec.allow_blank.unwrap_or(true));
    worksheet
        .add_data_validation(
            area.first.row,
            area.first.col,
            area.last.row,
            area.last.col,
            &rule,
        )
        .map_err(xlsx_error(&at))?;
    Ok(())
}
