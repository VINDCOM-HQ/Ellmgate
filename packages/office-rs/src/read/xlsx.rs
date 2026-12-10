use std::collections::HashMap;

use crate::error::{OfficeError, Result, malformed};
use crate::package::Package;
use crate::read::ReadOptions;
use crate::read::range::{
    CellRef, SheetRange, column_index, column_name, parse_cell, parse_sheet_range,
};
use crate::read::view::{View, plural};
use crate::xml::Element;

const MAX_MERGES_SHOWN: usize = 40;
const EXCEL_EPOCH_OFFSET_DAYS: i64 = 25_569;

struct SheetEntry {
    name: String,
    part: String,
    hidden: bool,
}

struct Workbook {
    sheets: Vec<SheetEntry>,
    shared: Vec<String>,
    formats: Vec<Option<String>>,
    names: Vec<(String, String)>,
}

fn builtin_format(id: u32) -> Option<&'static str> {
    Some(match id {
        1 => "0",
        2 => "0.00",
        3 => "#,##0",
        4 => "#,##0.00",
        9 => "0%",
        10 => "0.00%",
        11 => "0.00E+00",
        12 => "# ?/?",
        13 => "# ??/??",
        14 => "d/mm/yyyy",
        15 => "d-mmm-yy",
        16 => "d-mmm",
        17 => "mmm-yy",
        18 => "h:mm AM/PM",
        19 => "h:mm:ss AM/PM",
        20 => "h:mm",
        21 => "h:mm:ss",
        22 => "d/mm/yyyy h:mm",
        37 => "#,##0 ;(#,##0)",
        38 => "#,##0 ;[Red](#,##0)",
        39 => "#,##0.00;(#,##0.00)",
        40 => "#,##0.00;[Red](#,##0.00)",
        45 => "mm:ss",
        46 => "[h]:mm:ss",
        47 => "mmss.0",
        48 => "##0.0E+0",
        49 => "@",
        _ => return None,
    })
}

fn rich_text(item: &Element) -> String {
    if let Some(plain) = item.child("t") {
        return plain.text();
    }
    item.children_named("r")
        .filter_map(|run| run.child("t"))
        .map(Element::text)
        .collect()
}

fn load_formats(package: &Package, workbook_part: &str) -> Result<Vec<Option<String>>> {
    let Some(styles_part) = package.related(workbook_part, "styles")?.into_iter().next() else {
        return Ok(Vec::new());
    };
    let Some(styles) = package.xml(&styles_part)? else {
        return Ok(Vec::new());
    };
    let custom: HashMap<u32, String> = styles
        .child("numFmts")
        .map(|list| {
            list.children_named("numFmt")
                .filter_map(|format| {
                    let id = format.attr("numFmtId")?.parse::<u32>().ok()?;
                    Some((id, format.attr("formatCode")?.to_string()))
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(styles
        .child("cellXfs")
        .map(|xfs| {
            xfs.children_named("xf")
                .map(|xf| {
                    let id = xf.attr("numFmtId").and_then(|id| id.parse::<u32>().ok())?;
                    custom
                        .get(&id)
                        .cloned()
                        .or_else(|| builtin_format(id).map(str::to_string))
                })
                .collect()
        })
        .unwrap_or_default())
}

fn load_workbook(package: &Package) -> Result<(Workbook, String)> {
    let main = package
        .main_part()
        .unwrap_or_else(|_| String::from("xl/workbook.xml"));
    let root = package
        .xml(&main)?
        .ok_or_else(|| malformed("the package has no Excel workbook part"))?;
    let relationships = package.relationships(&main)?;
    let sheets = root
        .child("sheets")
        .map(|list| {
            list.children_named("sheet")
                .filter_map(|sheet| {
                    let id = sheet.attr_q("r:id").or_else(|| sheet.attr("id"))?;
                    let part = relationships
                        .iter()
                        .find(|rel| rel.id == id)?
                        .target
                        .clone();
                    Some(SheetEntry {
                        name: sheet.attr("name").unwrap_or("Sheet").to_string(),
                        part,
                        hidden: sheet.attr("state").is_some_and(|state| state != "visible"),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let shared = match package.related(&main, "sharedStrings")?.into_iter().next() {
        Some(part) => package
            .xml(&part)?
            .map(|sst| sst.children_named("si").map(rich_text).collect())
            .unwrap_or_default(),
        None => Vec::new(),
    };
    let names = root
        .child("definedNames")
        .map(|list| {
            list.children_named("definedName")
                .filter(|name| name.attr("hidden") != Some("1"))
                .map(|name| {
                    (
                        name.attr("name").unwrap_or_default().to_string(),
                        name.text(),
                    )
                })
                .collect()
        })
        .unwrap_or_default();
    let formats = load_formats(package, &main)?;
    Ok((
        Workbook {
            sheets,
            shared,
            formats,
            names,
        },
        main,
    ))
}

fn is_name_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || ch == '_' || ch == '.'
}

fn shift_reference(token: &str, rows: i64, cols: i64) -> Option<String> {
    let bytes: Vec<char> = token.chars().collect();
    let mut index = 0;
    let col_absolute = bytes.first() == Some(&'$');
    if col_absolute {
        index += 1;
    }
    let letters_start = index;
    while index < bytes.len() && bytes[index].is_ascii_alphabetic() {
        index += 1;
    }
    let letters: String = bytes[letters_start..index].iter().collect();
    let row_absolute = bytes.get(index) == Some(&'$');
    if row_absolute {
        index += 1;
    }
    let digits: String = bytes[index..].iter().collect();
    if digits.is_empty() || !digits.chars().all(|ch| ch.is_ascii_digit()) {
        return None;
    }
    let col = i64::from(column_index(&letters)?);
    let row = digits.parse::<i64>().ok()?;
    let new_col = if col_absolute { col } else { col + cols };
    let new_row = if row_absolute { row } else { row + rows };
    if new_col < 1 || new_row < 1 {
        return Some(String::from("#REF!"));
    }
    Some(format!(
        "{}{}{}{}",
        if col_absolute { "$" } else { "" },
        column_name(u32::try_from(new_col).ok()?),
        if row_absolute { "$" } else { "" },
        new_row
    ))
}

pub(super) fn shift_formula(formula: &str, rows: i64, cols: i64) -> String {
    let chars: Vec<char> = formula.chars().collect();
    let mut out = String::with_capacity(formula.len());
    let mut index = 0;
    while index < chars.len() {
        let ch = chars[index];
        if ch == '"' {
            let start = index;
            index += 1;
            while index < chars.len() {
                if chars[index] == '"' {
                    if chars.get(index + 1) == Some(&'"') {
                        index += 2;
                        continue;
                    }
                    break;
                }
                index += 1;
            }
            index = (index + 1).min(chars.len());
            out.extend(&chars[start..index]);
            continue;
        }
        let starts_token = (ch == '$' || ch.is_ascii_alphabetic())
            && (index == 0 || !is_name_char(chars[index - 1]));
        if starts_token {
            let start = index;
            while index < chars.len()
                && (chars[index] == '$' || chars[index].is_ascii_alphanumeric())
            {
                index += 1;
            }
            let token: String = chars[start..index].iter().collect();
            let followed_by_name = chars
                .get(index)
                .is_some_and(|next| *next == '(' || is_name_char(*next));
            match shift_reference(&token, rows, cols) {
                Some(shifted) if !followed_by_name => out.push_str(&shifted),
                _ => out.push_str(&token),
            }
            continue;
        }
        out.push(ch);
        index += 1;
    }
    out
}

fn quote(text: &str) -> String {
    let escaped = text
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
        .replace('\r', "");
    format!("\"{escaped}\"")
}

fn civil_date(days_since_epoch: i64) -> (i64, i64, i64) {
    let z = days_since_epoch + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

fn is_date_format(code: &str) -> bool {
    let mut in_quotes = false;
    let mut in_brackets = false;
    for ch in code.chars() {
        match ch {
            '"' => in_quotes = !in_quotes,
            '[' if !in_quotes => in_brackets = true,
            ']' if !in_quotes => in_brackets = false,
            'd' | 'm' | 'y' | 'D' | 'M' | 'Y' if !in_quotes && !in_brackets => return true,
            _ => {}
        }
    }
    false
}

fn date_hint(value: &str, format: Option<&str>) -> Option<String> {
    let code = format?;
    if !is_date_format(code) {
        return None;
    }
    let serial = value.parse::<f64>().ok()?;
    if !(1.0..2_958_466.0).contains(&serial) {
        return None;
    }
    let (year, month, day) = civil_date(serial.floor() as i64 - EXCEL_EPOCH_OFFSET_DAYS);
    Some(format!(" ({year:04}-{month:02}-{day:02})"))
}

struct SharedFormula {
    origin: CellRef,
    text: String,
}

fn cell_value(cell: &Element, workbook: &Workbook) -> String {
    let raw = cell.child("v").map(Element::text).unwrap_or_default();
    match cell.attr("t").unwrap_or("n") {
        "s" => raw
            .trim()
            .parse::<usize>()
            .ok()
            .and_then(|index| workbook.shared.get(index))
            .map(|text| quote(text))
            .unwrap_or_else(|| String::from("\"\"")),
        "inlineStr" => quote(&cell.child("is").map(rich_text).unwrap_or_default()),
        "str" | "d" => quote(&raw),
        "b" => String::from(if raw.trim() == "1" { "TRUE" } else { "FALSE" }),
        _ => raw,
    }
}

fn describe_cell(
    cell: &Element,
    position: CellRef,
    workbook: &Workbook,
    shared: &mut HashMap<String, SharedFormula>,
) -> Option<String> {
    let address = format!("{}{}", column_name(position.col), position.row);
    let format = cell
        .attr("s")
        .and_then(|index| index.parse::<usize>().ok())
        .and_then(|index| workbook.formats.get(index).cloned().flatten());
    let value = cell_value(cell, workbook);
    let formula = cell.child("f").and_then(|formula| {
        let text = formula.text();
        let shared_id = formula
            .attr("si")
            .filter(|_| formula.attr("t") == Some("shared"));
        match shared_id {
            Some(id) if text.trim().is_empty() => shared.get(id).map(|origin| {
                shift_formula(
                    &origin.text,
                    i64::from(position.row) - i64::from(origin.origin.row),
                    i64::from(position.col) - i64::from(origin.origin.col),
                )
            }),
            Some(id) => {
                shared.insert(
                    id.to_string(),
                    SharedFormula {
                        origin: position,
                        text: text.clone(),
                    },
                );
                Some(text)
            }
            None => Some(text).filter(|text| !text.is_empty()),
        }
    });
    if formula.is_none() && value.is_empty() {
        return None;
    }
    let numeric = !value.starts_with('"') && !value.is_empty();
    let hint = if numeric {
        date_hint(&value, format.as_deref()).unwrap_or_default()
    } else {
        String::new()
    };
    let shown_format = format
        .filter(|code| numeric && code != "General" && code != "@")
        .map(|code| format!(" [{code}]"))
        .unwrap_or_default();
    Some(match formula {
        Some(formula) if value.is_empty() => format!("{address} ={formula}{shown_format}"),
        Some(formula) => format!("{address} ={formula} → {value}{hint}{shown_format}"),
        None => format!("{address} {value}{hint}{shown_format}"),
    })
}

fn sheet_heading(entry: &SheetEntry, root: &Element, empty: bool) -> String {
    let mut details = Vec::new();
    if let Some(dimension) = root.child("dimension").and_then(|d| d.attr("ref")) {
        details.push(dimension.to_string());
    }
    let frozen = root
        .child("sheetViews")
        .and_then(|views| views.child("sheetView"))
        .and_then(|view| view.child("pane"))
        .filter(|pane| {
            pane.attr("state")
                .is_some_and(|state| state.starts_with("frozen"))
        })
        .and_then(|pane| pane.attr("topLeftCell"));
    if let Some(cell) = frozen {
        details.push(format!("frozen at {cell}"));
    }
    if entry.hidden {
        details.push(String::from("hidden"));
    }
    if empty {
        details.push(String::from("empty"));
    }
    if details.is_empty() {
        format!("Sheet {}", quote(&entry.name))
    } else {
        format!("Sheet {} ({})", quote(&entry.name), details.join(", "))
    }
}

fn sheet_extras(
    package: &Package,
    entry: &SheetEntry,
    root: &Element,
    view: &mut View,
) -> Result<()> {
    let merges: Vec<String> = root
        .child("mergeCells")
        .map(|list| {
            list.children_named("mergeCell")
                .filter_map(|merge| merge.attr("ref").map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    if !merges.is_empty() {
        let shown: Vec<&str> = merges
            .iter()
            .take(MAX_MERGES_SHOWN)
            .map(String::as_str)
            .collect();
        let more = merges.len().saturating_sub(MAX_MERGES_SHOWN);
        let tail = if more > 0 {
            format!(" and {more} more")
        } else {
            String::new()
        };
        view.line(format!("merged: {}{tail}", shown.join(", ")));
    }
    for table_part in package.related(&entry.part, "table")? {
        if let Some(table) = package.xml(&table_part)? {
            view.line(format!(
                "table {} {}",
                table
                    .attr("displayName")
                    .or_else(|| table.attr("name"))
                    .unwrap_or("Table"),
                table.attr("ref").unwrap_or_default()
            ));
        }
    }
    let validations = root
        .child("dataValidations")
        .map_or(0, |list| list.children_named("dataValidation").count());
    let conditional: usize = root
        .children_named("conditionalFormatting")
        .map(|group| group.children_named("cfRule").count().max(1))
        .sum();
    if validations + conditional > 0 {
        view.line(format!(
            "rules: {}, {}",
            plural(validations, "data validation", "data validations"),
            plural(conditional, "conditional format", "conditional formats")
        ));
    }
    Ok(())
}

fn sheet_lines(
    package: &Package,
    entry: &SheetEntry,
    workbook: &Workbook,
    range: Option<&SheetRange>,
    view: &mut View,
) -> Result<()> {
    let root = package
        .xml(&entry.part)?
        .ok_or_else(|| malformed(format!("the sheet {} is missing", entry.name)))?;
    let rows: Vec<&Element> = root
        .child("sheetData")
        .map(|data| data.children_named("row").collect())
        .unwrap_or_default();
    view.line(sheet_heading(entry, &root, rows.is_empty()));
    let mut shared = HashMap::new();
    let mut next_row = 1u32;
    for row in rows {
        let row_number = row
            .attr("r")
            .and_then(|r| r.parse::<u32>().ok())
            .unwrap_or(next_row);
        next_row = row_number + 1;
        let mut next_col = 1u32;
        let mut cells = Vec::new();
        for cell in row.children_named("c") {
            let position = cell.attr("r").and_then(parse_cell).unwrap_or(CellRef {
                col: next_col,
                row: row_number,
            });
            next_col = position.col + 1;
            let described = describe_cell(cell, position, workbook, &mut shared);
            if range.is_some_and(|range| !range.contains(position)) {
                continue;
            }
            if let Some(text) = described {
                cells.push(text);
            }
        }
        if !cells.is_empty() {
            view.item(&format!("row {row_number}"), &cells.join(" | "));
        }
        if view.full() {
            return Ok(());
        }
    }
    sheet_extras(package, entry, &root, view)
}

pub(super) fn view(bytes: &[u8], options: &ReadOptions) -> Result<String> {
    let package = Package::open(bytes)?;
    let (workbook, _) = load_workbook(&package)?;
    let range = options
        .range
        .as_deref()
        .map(parse_sheet_range)
        .transpose()?;
    let selected: Vec<&SheetEntry> = match range.as_ref().and_then(|range| range.sheet.as_deref()) {
        Some(name) => {
            let found: Vec<&SheetEntry> = workbook
                .sheets
                .iter()
                .filter(|entry| entry.name.eq_ignore_ascii_case(name))
                .collect();
            if found.is_empty() {
                let known: Vec<&str> = workbook
                    .sheets
                    .iter()
                    .map(|entry| entry.name.as_str())
                    .collect();
                return Err(OfficeError::Invalid(format!(
                    "There is no sheet named \"{name}\". Sheets: {}",
                    known.join(", ")
                )));
            }
            found
        }
        None => workbook
            .sheets
            .iter()
            .take(if range.is_some() { 1 } else { usize::MAX })
            .collect(),
    };
    let mut view = View::new(options.max_lines);
    for entry in selected {
        sheet_lines(&package, entry, &workbook, range.as_ref(), &mut view)?;
        if view.full() {
            break;
        }
    }
    if range.is_none() && !workbook.names.is_empty() {
        for (name, target) in &workbook.names {
            view.line(format!("name {name} = {target}"));
        }
    }
    let body = view.finish("pass range, such as Sheet1!A1:H200, or a smaller offset and limit");
    Ok(format!(
        "Excel workbook, {}\nLocators: cells are A1 addresses on the named sheet; =formula → cached value; [number format].\n{body}",
        plural(workbook.sheets.len(), "sheet", "sheets")
    ))
}

#[cfg(test)]
#[path = "xlsx_tests.rs"]
mod tests;
