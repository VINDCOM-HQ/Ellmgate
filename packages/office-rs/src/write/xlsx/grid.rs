use std::collections::BTreeMap;

use serde_json::Value;

use crate::error::Result;
use crate::write::Finding;
use crate::write::invalid;
use crate::write::xlsx::address::{self, MAX_COLS, MAX_ROWS, Pos};
use crate::write::xlsx::cells::{self, Cell, Content};
use crate::write::xlsx::spec::SheetSpec;

pub(super) struct Grid {
    pub cells: BTreeMap<Pos, Cell>,
    pub header: Option<(u32, u16, u16)>,
    pub findings: Vec<Finding>,
}

impl Grid {
    pub(super) fn used(&self) -> Option<(Pos, Pos)> {
        let first_row = self.cells.keys().map(|at| at.row).min()?;
        let last_row = self.cells.keys().map(|at| at.row).max()?;
        let first_col = self.cells.keys().map(|at| at.col).min()?;
        let last_col = self.cells.keys().map(|at| at.col).max()?;
        Some((
            Pos {
                row: first_row,
                col: first_col,
            },
            Pos {
                row: last_row,
                col: last_col,
            },
        ))
    }

    pub(super) fn formulas(&self) -> impl Iterator<Item = (Pos, &str)> {
        self.cells
            .iter()
            .filter_map(|(at, cell)| match &cell.content {
                Content::Formula(formula) => Some((*at, formula.as_str())),
                _ => None,
            })
    }
}

fn date_column(sheet: &SheetSpec, col: u16) -> bool {
    sheet
        .columns
        .get(usize::from(col))
        .and_then(|column| column.format.as_deref())
        .is_some_and(cells::is_date_format)
}

fn auto_header(rows: &[Vec<Value>]) -> bool {
    rows.len() >= 2
        && rows.first().is_some_and(|first| {
            !first.is_empty()
                && first.iter().all(|value| {
                    value.as_str().is_some_and(|text| {
                        !text.trim().is_empty()
                            && !text.starts_with('=')
                            && !cells::looks_numeric_text(text)
                    })
                })
        })
}

fn place(start: Pos, row: usize, col: usize, sheet: &str) -> Result<Pos> {
    let row = u32::try_from(row)
        .ok()
        .and_then(|row| start.row.checked_add(row));
    let col = u16::try_from(col)
        .ok()
        .and_then(|col| start.col.checked_add(col));
    match (row, col) {
        (Some(row), Some(col)) if row < MAX_ROWS && col < MAX_COLS => Ok(Pos { row, col }),
        _ => Err(invalid(format!(
            "{sheet}: the rows run past the last row or column of a sheet"
        ))),
    }
}

fn numeric_text_finding(at: &str, text: &str) -> Finding {
    Finding::new(
        at,
        format!(
            "\"{text}\" is stored as text, so it will not sum, sort or chart as a number; write the number and give the cell a format such as \"$#,##0.00\" or \"0.0%\""
        ),
    )
}

pub(super) fn build(sheet: &SheetSpec) -> Result<Grid> {
    let name = sheet.name.as_str();
    let start = match sheet.start.as_deref() {
        Some(text) => address::pos(text)
            .ok_or_else(|| invalid(format!("{name}: start \"{text}\" is not a cell such as A1")))?,
        None => Pos { row: 0, col: 0 },
    };
    let header = sheet.header.unwrap_or_else(|| auto_header(&sheet.rows));
    let mut cells = BTreeMap::new();
    let mut findings = Vec::new();
    let mut header_span = None;
    for (row_index, row) in sheet.rows.iter().enumerate() {
        let is_header = header && row_index == 0;
        for (col_index, value) in row.iter().enumerate() {
            let at = place(start, row_index, col_index, name)?;
            let label = format!("{name}!{}", address::address(at));
            let cell = cells::parse(value, &label, !is_header && date_column(sheet, at.col))?;
            if !is_header
                && !cell.literal
                && let Content::Text(text) = &cell.content
                && cells::looks_numeric_text(text)
            {
                findings.push(numeric_text_finding(&label, text));
            }
            if cell.content != Content::Blank || cell.style.is_some() || cell.format.is_some() {
                cells.insert(at, cell);
            }
        }
        if is_header && !row.is_empty() {
            let last = u16::try_from(row.len() - 1).unwrap_or(0);
            header_span = Some((start.row, start.col, start.col.saturating_add(last)));
        }
    }
    for (key, value) in &sheet.cells {
        let at = address::pos(key).ok_or_else(|| {
            invalid(format!(
                "{name}: \"{key}\" in cells is not a cell address such as B4"
            ))
        })?;
        let label = format!("{name}!{}", address::address(at));
        let cell = cells::parse(value, &label, date_column(sheet, at.col))?;
        if !cell.literal
            && let Content::Text(text) = &cell.content
            && cells::looks_numeric_text(text)
        {
            findings.push(numeric_text_finding(&label, text));
        }
        cells.insert(at, cell);
    }
    Ok(Grid {
        cells,
        header: header_span,
        findings,
    })
}
