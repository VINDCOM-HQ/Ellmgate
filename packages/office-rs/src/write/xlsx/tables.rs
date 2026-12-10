use rust_xlsxwriter::{Table, TableColumn, TableFunction, TableStyle, Worksheet};

use crate::error::Result;
use crate::write::invalid;
use crate::write::theme::Palette;
use crate::write::xlsx::address::{self, Area, Pos};
use crate::write::xlsx::cells::Content;
use crate::write::xlsx::grid::Grid;
use crate::write::xlsx::spec::TableSpec;

macro_rules! table_styles {
    ($($variant:ident),* $(,)?) => {
        fn style_named(name: &str) -> Option<TableStyle> {
            match name.to_ascii_lowercase().as_str() {
                $(n if n == stringify!($variant).to_ascii_lowercase() => Some(TableStyle::$variant),)*
                _ => None,
            }
        }
    };
}

table_styles!(
    None, Light1, Light2, Light3, Light4, Light5, Light6, Light7, Light8, Light9, Light10, Light11,
    Light12, Light13, Light14, Light15, Light16, Light17, Light18, Light19, Light20, Light21,
    Medium1, Medium2, Medium3, Medium4, Medium5, Medium6, Medium7, Medium8, Medium9, Medium10,
    Medium11, Medium12, Medium13, Medium14, Medium15, Medium16, Medium17, Medium18, Medium19,
    Medium20, Medium21, Medium22, Medium23, Medium24, Medium25, Medium26, Medium27, Medium28,
    Dark1, Dark2, Dark3, Dark4, Dark5, Dark6, Dark7, Dark8, Dark9, Dark10, Dark11,
);

fn default_style(palette: &Palette) -> TableStyle {
    match palette.name {
        "modern" => TableStyle::Medium7,
        "minimal" => TableStyle::Medium1,
        "warm" => TableStyle::Medium3,
        _ => TableStyle::Medium2,
    }
}

fn function_named(name: &str) -> Option<TableFunction> {
    Some(match name.to_ascii_lowercase().as_str() {
        "sum" => TableFunction::Sum,
        "average" => TableFunction::Average,
        "count" => TableFunction::Count,
        "countnumbers" | "countnums" => TableFunction::CountNumbers,
        "max" => TableFunction::Max,
        "min" => TableFunction::Min,
        "stddev" => TableFunction::StdDev,
        "var" => TableFunction::Var,
        _ => return None,
    })
}

fn valid_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars
        .next()
        .is_some_and(|first| first.is_alphabetic() || first == '_' || first == '\\')
        && name.len() <= 255
        && chars.all(|ch| ch.is_alphanumeric() || ch == '_' || ch == '.')
        && address::pos(name).is_none()
}

pub(super) struct Placed {
    pub area: Area,
    pub with_totals: bool,
}

pub(super) fn areas(sheet: &str, tables: &[TableSpec]) -> Result<Vec<Placed>> {
    tables
        .iter()
        .map(|table| {
            let area = address::area(&table.range).ok_or_else(|| {
                invalid(format!(
                    "{sheet}: table range \"{}\" is not a range such as A1:D20",
                    table.range
                ))
            })?;
            if area.rows() < 2 {
                return Err(invalid(format!(
                    "{sheet}!{}: a table needs a header row and at least one data row",
                    address::area_text(area)
                )));
            }
            Ok(Placed {
                area,
                with_totals: !table.totals.is_empty(),
            })
        })
        .collect()
}

fn headers(grid: &Grid, area: Area, sheet: &str) -> Result<Vec<String>> {
    let mut seen: Vec<String> = Vec::new();
    for col in area.first.col..=area.last.col {
        let at = Pos {
            row: area.first.row,
            col,
        };
        let text = match grid.cells.get(&at).map(|cell| &cell.content) {
            Some(Content::Text(text)) if !text.trim().is_empty() => text.trim().to_string(),
            _ => {
                return Err(invalid(format!(
                    "{sheet}!{}: a table's first row holds its column headers, so this cell needs text",
                    address::address(at)
                )));
            }
        };
        if seen
            .iter()
            .any(|existing| existing.eq_ignore_ascii_case(&text))
        {
            return Err(invalid(format!(
                "{sheet}!{}: the table already has a column called \"{text}\"",
                address::address(at)
            )));
        }
        seen.push(text);
    }
    Ok(seen)
}

pub(super) fn add(
    worksheet: &mut Worksheet,
    sheet: &str,
    grid: &Grid,
    spec: &TableSpec,
    placed: &Placed,
    index: usize,
    palette: &Palette,
) -> Result<()> {
    let area = placed.area;
    let names = headers(grid, area, sheet)?;
    for key in spec.totals.keys() {
        if !names.iter().any(|name| name.eq_ignore_ascii_case(key)) {
            return Err(invalid(format!(
                "{sheet}: table totals name \"{key}\", which is not one of its columns ({})",
                names.join(", ")
            )));
        }
    }
    let columns: Vec<TableColumn> = names
        .iter()
        .map(|name| {
            let column = TableColumn::new().set_header(name);
            match spec
                .totals
                .iter()
                .find(|(key, _)| key.eq_ignore_ascii_case(name))
                .map(|(_, value)| value.as_str())
            {
                Some(value) => match function_named(value) {
                    Some(function) => column.set_total_function(function),
                    None => column.set_total_label(value),
                },
                None => column,
            }
        })
        .collect();
    let style = match spec.style.as_deref() {
        Some(name) => style_named(name.trim_start_matches("TableStyle")).ok_or_else(|| {
            invalid(format!(
                "{sheet}: table style \"{name}\" is not an Excel table style such as Medium2, Light9 or Dark1"
            ))
        })?,
        None => default_style(palette),
    };
    let name = spec
        .name
        .clone()
        .unwrap_or_else(|| format!("Table{}", index + 1));
    if !valid_name(&name) {
        return Err(invalid(format!(
            "{sheet}: table name \"{name}\" must start with a letter and hold only letters, digits, _ and ."
        )));
    }
    let last_row = if placed.with_totals {
        let below = area.last.row + 1;
        if (area.first.col..=area.last.col)
            .any(|col| grid.cells.contains_key(&Pos { row: below, col }))
        {
            return Err(invalid(format!(
                "{sheet}: the totals row of table {name} goes in row {}, which already holds data",
                below + 1
            )));
        }
        below
    } else {
        area.last.row
    };
    let table = Table::new()
        .set_name(&name)
        .set_style(style)
        .set_columns(&columns)
        .set_total_row(placed.with_totals)
        .set_banded_rows(spec.banded.unwrap_or(true))
        .set_autofilter(spec.filter.unwrap_or(true));
    worksheet
        .add_table(
            area.first.row,
            area.first.col,
            last_row,
            area.last.col,
            &table,
        )
        .map_err(|error| invalid(format!("{sheet}: table {name} could not be added: {error}")))?;
    Ok(())
}
