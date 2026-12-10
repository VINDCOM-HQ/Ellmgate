use rust_xlsxwriter::{Format, FormatAlign, FormatBorder, FormatPattern, FormatUnderline};
use serde_json::{Map, Value};

use crate::error::Result;
use crate::write::invalid;
use crate::write::theme::{Palette, parse_colour};

const INPUT_BLUE: u32 = 0x0000FF;
const LINK_GREEN: u32 = 0x008000;
const ASSUMPTION_FILL: u32 = 0xFFF2CC;

pub(super) const NAMED_STYLES: [&str; 23] = [
    "header",
    "subheader",
    "title",
    "input",
    "assumption",
    "calc",
    "link",
    "total",
    "note",
    "good",
    "bad",
    "neutral",
    "currency",
    "accounting",
    "integer",
    "decimal",
    "percent",
    "multiple",
    "date",
    "datetime",
    "wrap",
    "bold",
    "centre",
];

const STYLE_KEYS: [&str; 12] = [
    "bold",
    "italic",
    "underline",
    "colour",
    "fill",
    "size",
    "align",
    "valign",
    "wrap",
    "border",
    "indent",
    "format",
];

fn named(format: Format, name: &str, palette: &Palette) -> std::result::Result<Format, ()> {
    Ok(match name {
        "header" => format
            .set_bold()
            .set_font_color(0xFFFFFF)
            .set_background_color(palette.primary)
            .set_pattern(FormatPattern::Solid)
            .set_border_bottom(FormatBorder::Thin)
            .set_text_wrap()
            .set_align(FormatAlign::VerticalCenter),
        "subheader" => format
            .set_bold()
            .set_background_color(palette.light)
            .set_pattern(FormatPattern::Solid),
        "title" => format
            .set_bold()
            .set_font_size(14)
            .set_font_color(palette.primary),
        "input" => format.set_font_color(INPUT_BLUE),
        "assumption" => format
            .set_font_color(INPUT_BLUE)
            .set_background_color(ASSUMPTION_FILL)
            .set_pattern(FormatPattern::Solid),
        "calc" => format.set_font_color(0x000000),
        "link" => format.set_font_color(LINK_GREEN),
        "total" => format
            .set_bold()
            .set_border_top(FormatBorder::Thin)
            .set_border_bottom(FormatBorder::Double),
        "note" => format.set_italic().set_font_color(palette.muted),
        "good" => format
            .set_font_color(0x006100)
            .set_background_color(0xC6EFCE)
            .set_pattern(FormatPattern::Solid),
        "bad" => format
            .set_font_color(0x9C0006)
            .set_background_color(0xFFC7CE)
            .set_pattern(FormatPattern::Solid),
        "neutral" => format
            .set_font_color(0x9C5700)
            .set_background_color(0xFFEB9C)
            .set_pattern(FormatPattern::Solid),
        "currency" => format.set_num_format("$#,##0.00;($#,##0.00);\"-\""),
        "accounting" => {
            format.set_num_format("_-$* #,##0.00_-;-$* #,##0.00_-;_-$* \"-\"??_-;_-@_-")
        }
        "integer" => format.set_num_format("#,##0;(#,##0);\"-\""),
        "decimal" => format.set_num_format("#,##0.00;(#,##0.00);\"-\""),
        "percent" => format.set_num_format("0.0%"),
        "multiple" => format.set_num_format("0.0x"),
        "date" => format.set_num_format("dd/mm/yyyy"),
        "datetime" => format.set_num_format("dd/mm/yyyy hh:mm"),
        "wrap" => format.set_text_wrap(),
        "bold" => format.set_bold(),
        "centre" | "center" => format.set_align(FormatAlign::Center),
        _ => return Err(()),
    })
}

fn colour(value: &Value, at: &str, key: &str) -> Result<u32> {
    value.as_str().and_then(parse_colour).ok_or_else(|| {
        invalid(format!(
            "{at}: style {key} must be a colour such as \"#1F3864\""
        ))
    })
}

fn border(value: &Value, at: &str) -> Result<(FormatBorder, &'static str)> {
    let text = value.as_str().unwrap_or_default();
    let (weight, side) = text.split_once('-').unwrap_or((text, "box"));
    let kind = match weight {
        "thin" => FormatBorder::Thin,
        "medium" => FormatBorder::Medium,
        "thick" => FormatBorder::Thick,
        "double" => FormatBorder::Double,
        "dashed" => FormatBorder::Dashed,
        _ => {
            return Err(invalid(format!(
                "{at}: style border is thin, medium, thick, double or dashed, optionally with -top, -bottom or -box"
            )));
        }
    };
    let side = match side {
        "top" => "top",
        "bottom" => "bottom",
        _ => "box",
    };
    Ok((kind, side))
}

fn custom(mut format: Format, object: &Map<String, Value>, at: &str) -> Result<Format> {
    if let Some(unknown) = object
        .keys()
        .find(|key| !STYLE_KEYS.contains(&key.as_str()))
    {
        return Err(invalid(format!(
            "{at}: unknown style key \"{unknown}\"; use {}",
            STYLE_KEYS.join(", ")
        )));
    }
    if object.get("bold").and_then(Value::as_bool) == Some(true) {
        format = format.set_bold();
    }
    if object.get("italic").and_then(Value::as_bool) == Some(true) {
        format = format.set_italic();
    }
    if object.get("underline").and_then(Value::as_bool) == Some(true) {
        format = format.set_underline(FormatUnderline::Single);
    }
    if object.get("wrap").and_then(Value::as_bool) == Some(true) {
        format = format.set_text_wrap();
    }
    if let Some(value) = object.get("colour") {
        format = format.set_font_color(colour(value, at, "colour")?);
    }
    if let Some(value) = object.get("fill") {
        format = format
            .set_background_color(colour(value, at, "fill")?)
            .set_pattern(FormatPattern::Solid);
    }
    if let Some(size) = object.get("size").and_then(Value::as_f64) {
        if !(6.0..=72.0).contains(&size) {
            return Err(invalid(format!(
                "{at}: style size must be between 6 and 72 points"
            )));
        }
        format = format.set_font_size(size);
    }
    if let Some(indent) = object.get("indent").and_then(Value::as_u64) {
        format = format.set_indent(u8::try_from(indent.min(15)).unwrap_or(15));
    }
    if let Some(align) = object.get("align").and_then(Value::as_str) {
        format = format.set_align(match align {
            "left" => FormatAlign::Left,
            "right" => FormatAlign::Right,
            "centre" | "center" => FormatAlign::Center,
            _ => {
                return Err(invalid(format!(
                    "{at}: style align is left, centre or right"
                )));
            }
        });
    }
    if let Some(valign) = object.get("valign").and_then(Value::as_str) {
        format = format.set_align(match valign {
            "top" => FormatAlign::Top,
            "middle" | "centre" | "center" => FormatAlign::VerticalCenter,
            "bottom" => FormatAlign::Bottom,
            _ => {
                return Err(invalid(format!(
                    "{at}: style valign is top, middle or bottom"
                )));
            }
        });
    }
    if let Some(value) = object.get("border") {
        let (kind, side) = border(value, at)?;
        format = match side {
            "top" => format.set_border_top(kind),
            "bottom" => format.set_border_bottom(kind),
            _ => format.set_border(kind),
        };
    }
    if let Some(code) = object.get("format").and_then(Value::as_str) {
        format = format.set_num_format(code);
    }
    Ok(format)
}

pub(super) fn apply(format: Format, style: &Value, palette: &Palette, at: &str) -> Result<Format> {
    match style {
        Value::String(names) => names
            .split(['+', ',', ' '])
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .try_fold(format, |format, name| {
                named(format, &name.to_ascii_lowercase(), palette).map_err(|()| {
                    invalid(format!(
                        "{at}: \"{name}\" is not a named style; use {} or an object such as {{\"bold\": true, \"fill\": \"#D9E2F3\"}}",
                        NAMED_STYLES.join(", ")
                    ))
                })
            }),
        Value::Object(object) => custom(format, object, at),
        Value::Array(items) => items
            .iter()
            .try_fold(format, |format, item| apply(format, item, palette, at)),
        _ => Err(invalid(format!(
            "{at}: a style is a name such as \"total\", several joined with +, or an object"
        ))),
    }
}

#[cfg(test)]
#[path = "style_tests.rs"]
mod tests;
