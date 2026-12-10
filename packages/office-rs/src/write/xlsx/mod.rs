mod address;
mod cells;
mod charts;
mod evaluate;
mod formula;
mod grid;
mod rules;
mod spec;
mod style;
mod tables;

use std::collections::{BTreeMap, HashSet};

use rust_xlsxwriter::{
    DocProperties, Format, FormatUnderline, Formula, Note, Url, Workbook, Worksheet,
};
use serde_json::Value;

use crate::error::{OfficeError, Result};
use crate::write::theme::{self, Palette, parse_colour};
use crate::write::{Finding, Written, invalid, parse_spec, plural};
use address::{Area, Pos};
use cells::{Cell, Content};
use evaluate::Evaluation;
use grid::Grid;
use spec::{SheetSpec, WorkbookSpec};

const MAX_CELLS: usize = 1_000_000;
const MAX_CHARTS: usize = 50;
const AUTOFIT_MAX_PIXELS: u32 = 420;
const AUTO_FREEZE_ROWS: usize = 15;
const FORBIDDEN_SHEET_CHARS: [char; 7] = ['[', ']', ':', '*', '?', '/', '\\'];

fn xlsx_error(context: &str) -> impl Fn(rust_xlsxwriter::XlsxError) -> OfficeError + '_ {
    move |error| invalid(format!("{context}: {error}"))
}

fn check_sheet_names(sheets: &[SheetSpec]) -> Result<()> {
    if sheets.is_empty() {
        return Err(invalid("spec.sheets: a workbook needs at least one sheet"));
    }
    let mut seen: HashSet<String> = HashSet::new();
    for sheet in sheets {
        let name = sheet.name.as_str();
        if name.trim().is_empty() {
            return Err(invalid("spec.sheets: every sheet needs a name"));
        }
        if name.chars().count() > 31 {
            return Err(invalid(format!(
                "sheet \"{name}\": a sheet name can be at most 31 characters"
            )));
        }
        if name.contains(FORBIDDEN_SHEET_CHARS) || name.starts_with('\'') || name.ends_with('\'') {
            return Err(invalid(format!(
                "sheet \"{name}\": a sheet name cannot contain [ ] : * ? / \\ or start or end with '"
            )));
        }
        if !seen.insert(name.to_lowercase()) {
            return Err(invalid(format!(
                "sheet \"{name}\": another sheet already has this name (names ignore case)"
            )));
        }
    }
    Ok(())
}

fn apply_properties(workbook: &mut Workbook, spec: &WorkbookSpec) {
    let Some(given) = &spec.properties else {
        return;
    };
    let mut properties = DocProperties::new();
    if let Some(text) = &given.title {
        properties = properties.set_title(text);
    }
    if let Some(text) = &given.subject {
        properties = properties.set_subject(text);
    }
    if let Some(text) = &given.author {
        properties = properties.set_author(text);
    }
    if let Some(text) = &given.manager {
        properties = properties.set_manager(text);
    }
    if let Some(text) = &given.company {
        properties = properties.set_company(text);
    }
    if let Some(text) = &given.category {
        properties = properties.set_category(text);
    }
    if let Some(text) = &given.keywords {
        properties = properties.set_keywords(text);
    }
    if let Some(text) = &given.comments {
        properties = properties.set_comment(text);
    }
    workbook.set_properties(&properties);
}

fn inside_any(at: Pos, areas: &[Area]) -> bool {
    areas.iter().any(|area| {
        at.row >= area.first.row
            && at.row <= area.last.row
            && at.col >= area.first.col
            && at.col <= area.last.col
    })
}

struct SheetPlan<'a> {
    index: usize,
    sheet: &'a SheetSpec,
    grid: &'a Grid,
    table_areas: Vec<Area>,
    palette: &'a Palette,
    evaluation: &'a Evaluation,
}

fn cell_format(plan: &SheetPlan<'_>, at: Pos, cell: &Cell, label: &str) -> Result<Format> {
    let in_header = plan
        .grid
        .header
        .is_some_and(|(row, first, last)| at.row == row && at.col >= first && at.col <= last);
    let mut format = Format::new();
    if in_header {
        if !inside_any(at, &plan.table_areas) {
            format = style::apply(format, &Value::from("header"), plan.palette, label)?;
        }
    } else if let Some(column) = plan.sheet.columns.get(usize::from(at.col)) {
        if let Some(column_style) = &column.style {
            format = style::apply(format, column_style, plan.palette, label)?;
        }
        if let Some(code) = &column.format {
            format = format.set_num_format(code);
        }
    }
    if let Some(cell_style) = &cell.style {
        format = style::apply(format, cell_style, plan.palette, label)?;
    }
    if let Some(code) = &cell.format {
        format = format.set_num_format(code);
    }
    Ok(format)
}

fn link_target(link: &str, label: &str) -> Result<String> {
    let lower = link.trim().to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("mailto:") {
        return Ok(link.trim().to_string());
    }
    if let Some(place) = link.trim().strip_prefix('#') {
        return Ok(format!("internal:{place}"));
    }
    Err(invalid(format!(
        "{label}: a link must start with https://, mailto: or # (a place in the workbook)"
    )))
}

fn write_cell(worksheet: &mut Worksheet, plan: &SheetPlan<'_>, at: Pos, cell: &Cell) -> Result<()> {
    let label = format!("{}!{}", plan.sheet.name, address::address(at));
    let format = cell_format(plan, at, cell, &label)?;
    let (row, col) = (at.row, at.col);
    if let Some(link) = &cell.link {
        let target = link_target(link, &label)?;
        let text = match &cell.content {
            Content::Text(text) => text.clone(),
            _ => link.clone(),
        };
        let link_format = if cell.style.is_none() && cell.format.is_none() {
            format
                .set_font_color(plan.palette.accent)
                .set_underline(FormatUnderline::Single)
        } else {
            format
        };
        worksheet
            .write_url_with_format(row, col, Url::new(target).set_text(text), &link_format)
            .map_err(xlsx_error(&label))?;
    } else {
        match &cell.content {
            Content::Blank => {
                worksheet
                    .write_blank(row, col, &format)
                    .map_err(xlsx_error(&label))?;
            }
            Content::Number(number) => {
                worksheet
                    .write_number_with_format(row, col, *number, &format)
                    .map_err(xlsx_error(&label))?;
            }
            Content::Text(text) => {
                worksheet
                    .write_string_with_format(row, col, text, &format)
                    .map_err(xlsx_error(&label))?;
            }
            Content::Bool(flag) => {
                worksheet
                    .write_boolean_with_format(row, col, *flag, &format)
                    .map_err(xlsx_error(&label))?;
            }
            Content::Formula(text) => {
                let mut written = Formula::new(format!("={text}"));
                if let Some(outcome) = plan.evaluation.outcomes.get(&(plan.index, at)) {
                    written = written.set_result(outcome.cached());
                }
                worksheet
                    .write_formula_with_format(row, col, written, &format)
                    .map_err(xlsx_error(&label))?;
            }
        }
    }
    if let Some(text) = &cell.note {
        worksheet
            .insert_note(row, col, &Note::new(text).set_author("Ellmgate"))
            .map_err(xlsx_error(&label))?;
    }
    Ok(())
}

fn write_merges(worksheet: &mut Worksheet, plan: &SheetPlan<'_>) -> Result<()> {
    for range in &plan.sheet.merges {
        let name = &plan.sheet.name;
        let area = address::area(range).ok_or_else(|| {
            invalid(format!(
                "{name}: merge \"{range}\" is not a range such as A1:D1"
            ))
        })?;
        let label = format!("{name}!{}", address::area_text(area));
        let first = plan.grid.cells.get(&area.first);
        let format = match first {
            Some(cell) => cell_format(plan, area.first, cell, &label)?,
            None => Format::new(),
        };
        let text = match first.map(|cell| &cell.content) {
            Some(Content::Text(text)) => text.clone(),
            _ => String::new(),
        };
        worksheet
            .merge_range(
                area.first.row,
                area.first.col,
                area.last.row,
                area.last.col,
                &text,
                &format,
            )
            .map_err(xlsx_error(&label))?;
        if let Some(cell) =
            first.filter(|cell| !matches!(cell.content, Content::Text(_) | Content::Blank))
        {
            write_cell(worksheet, plan, area.first, cell)?;
        }
    }
    Ok(())
}

fn layout(worksheet: &mut Worksheet, plan: &SheetPlan<'_>) -> Result<()> {
    let sheet = plan.sheet;
    let name = sheet.name.as_str();
    worksheet.set_autofit_max_width(AUTOFIT_MAX_PIXELS);
    worksheet.autofit();
    for (index, column) in sheet.columns.iter().enumerate() {
        let col = u16::try_from(index).map_err(|_| invalid(format!("{name}: too many columns")))?;
        if let Some(width) = column.width {
            worksheet
                .set_column_width(col, width.clamp(0.5, 255.0))
                .map_err(xlsx_error(name))?;
        }
        if column.hidden {
            worksheet.set_column_hidden(col).map_err(xlsx_error(name))?;
        }
    }
    let freeze = match &sheet.freeze {
        Some(text) => Some(address::pos(text).ok_or_else(|| {
            invalid(format!(
                "{name}: freeze \"{text}\" is not a cell such as A2"
            ))
        })?),
        None => plan
            .grid
            .header
            .filter(|_| sheet.rows.len() > AUTO_FREEZE_ROWS)
            .map(|(row, _, _)| Pos {
                row: row + 1,
                col: 0,
            }),
    };
    if let Some(at) = freeze {
        worksheet
            .set_freeze_panes(at.row, at.col)
            .map_err(xlsx_error(name))?;
    }
    if let Some(range) = &sheet.autofilter {
        let area = address::area(range)
            .ok_or_else(|| invalid(format!("{name}: autofilter \"{range}\" is not a range")))?;
        worksheet
            .autofilter(area.first.row, area.first.col, area.last.row, area.last.col)
            .map_err(xlsx_error(name))?;
    }
    if let Some(text) = &sheet.tab_colour {
        let colour = parse_colour(text)
            .ok_or_else(|| invalid(format!("{name}: tabColour \"{text}\" is not a colour")))?;
        worksheet.set_tab_color(colour);
    }
    if sheet.hidden {
        worksheet.set_hidden(true);
    }
    if sheet.landscape {
        worksheet.set_landscape();
    }
    if sheet.fit_to_width {
        worksheet.set_print_fit_to_pages(1, 0);
    }
    if sheet.gridlines == Some(false) {
        worksheet.set_screen_gridlines(false);
    }
    if let Some(zoom) = sheet.zoom {
        worksheet.set_zoom(zoom.clamp(10, 400));
    }
    for (key, text) in &sheet.notes {
        let at = address::pos(key)
            .ok_or_else(|| invalid(format!("{name}: note cell \"{key}\" is not a cell address")))?;
        worksheet
            .insert_note(at.row, at.col, &Note::new(text).set_author("Ellmgate"))
            .map_err(xlsx_error(name))?;
    }
    Ok(())
}

fn fill_sheet(worksheet: &mut Worksheet, plan: &SheetPlan<'_>, names: &[&str]) -> Result<()> {
    let sheet = plan.sheet;
    worksheet
        .set_name(&sheet.name)
        .map_err(xlsx_error(&sheet.name))?;
    let merged_tails: Vec<Area> = sheet
        .merges
        .iter()
        .filter_map(|range| address::area(range))
        .collect();
    for (at, cell) in &plan.grid.cells {
        let merged_first = merged_tails.iter().any(|area| area.first == *at);
        if !merged_first {
            write_cell(worksheet, plan, *at, cell)?;
        }
    }
    write_merges(worksheet, plan)?;
    let placed = tables::areas(&sheet.name, &sheet.tables)?;
    for (index, (table, place)) in sheet.tables.iter().zip(&placed).enumerate() {
        tables::add(
            worksheet,
            &sheet.name,
            plan.grid,
            table,
            place,
            index,
            plan.palette,
        )?;
    }
    for rule in &sheet.conditional_formats {
        rules::conditional(worksheet, &sheet.name, rule, plan.palette)?;
    }
    for rule in &sheet.validations {
        rules::validation(worksheet, &sheet.name, rule)?;
    }
    if sheet.charts.len() > MAX_CHARTS {
        return Err(invalid(format!(
            "{}: at most {MAX_CHARTS} charts per sheet",
            sheet.name
        )));
    }
    let default_anchor = plan
        .grid
        .used()
        .map(|(first, last)| Pos {
            row: first.row,
            col: last.col.saturating_add(2),
        })
        .unwrap_or(Pos { row: 1, col: 1 });
    for (index, chart) in sheet.charts.iter().enumerate() {
        let context = charts::ChartContext {
            sheet: &sheet.name,
            sheets: names,
            palette: plan.palette,
            default_anchor,
        };
        charts::add(worksheet, chart, index, &context)?;
    }
    layout(worksheet, plan)
}

fn check_formulas(
    sheets: &[SheetSpec],
    grids: &[Grid],
    names: &BTreeMap<String, String>,
) -> Result<()> {
    for (sheet, grid) in sheets.iter().zip(grids) {
        for (at, text) in grid.formulas() {
            formula::check(text, &format!("{}!{}", sheet.name, address::address(at)))?;
        }
    }
    for (name, target) in names {
        formula::check(target.trim_start_matches('='), &format!("name {name}"))?;
    }
    Ok(())
}

fn compatibility(sheets: &[SheetSpec], grids: &[Grid]) -> Vec<Finding> {
    let mut uses: Vec<(&'static str, Vec<String>)> = Vec::new();
    for (sheet, grid) in sheets.iter().zip(grids) {
        for (at, text) in grid.formulas() {
            for name in formula::newer_functions(text) {
                let label = format!("{}!{}", sheet.name, address::address(at));
                match uses.iter_mut().find(|(known, _)| *known == name) {
                    Some((_, cells)) => cells.push(label),
                    None => uses.push((name, vec![label])),
                }
            }
        }
    }
    uses.into_iter()
        .map(|(name, cells)| {
            let first = cells.first().cloned().unwrap_or_default();
            let at = if cells.len() > 1 {
                format!("{first} and {} more", cells.len() - 1)
            } else {
                first
            };
            Finding::new(
                at,
                format!("{name} needs Excel 2021 or Microsoft 365; Excel 2019 and earlier show #NAME? instead of the result, so use an older equivalent (such as INDEX/MATCH for XLOOKUP) if the readers may have older Excel"),
            )
        })
        .collect()
}

fn summary(sheets: &[SheetSpec], grids: &[Grid], evaluation: &Evaluation) -> String {
    let described: Vec<String> = sheets
        .iter()
        .zip(grids)
        .map(|(sheet, grid)| match grid.used() {
            Some((first, last)) => format!(
                "{} ({})",
                sheet.name,
                address::area_text(Area { first, last })
            ),
            None => format!("{} (empty)", sheet.name),
        })
        .collect();
    let formulas: usize = grids.iter().map(|grid| grid.formulas().count()).sum();
    let charts: usize = sheets.iter().map(|sheet| sheet.charts.len()).sum();
    let tables: usize = sheets.iter().map(|sheet| sheet.tables.len()).sum();
    let mut parts = vec![format!(
        "{}: {}",
        plural(sheets.len(), "sheet", "sheets"),
        described.join(", ")
    )];
    if formulas > 0 {
        let checked = if evaluation.skipped == 0 {
            String::from("all evaluated")
        } else {
            format!(
                "{} evaluated, {} left for Excel",
                evaluation.evaluated, evaluation.skipped
            )
        };
        parts.push(format!(
            "{} ({checked})",
            plural(formulas, "formula", "formulas")
        ));
    }
    if charts > 0 {
        parts.push(plural(charts, "chart", "charts"));
    }
    if tables > 0 {
        parts.push(plural(tables, "table", "tables"));
    }
    parts.join("; ")
}

pub(super) fn create(spec_value: &Value) -> Result<Written> {
    let spec: WorkbookSpec = parse_spec(spec_value)?;
    let palette = theme::palette(spec.theme.as_deref())?;
    check_sheet_names(&spec.sheets)?;
    let grids: Vec<Grid> = spec.sheets.iter().map(grid::build).collect::<Result<_>>()?;
    let cell_count: usize = grids.iter().map(|grid| grid.cells.len()).sum();
    if cell_count > MAX_CELLS {
        return Err(OfficeError::Limit(format!(
            "the workbook has {cell_count} cells; at most {MAX_CELLS} can be written in one call"
        )));
    }
    check_formulas(&spec.sheets, &grids, &spec.names)?;
    let names: Vec<&str> = spec
        .sheets
        .iter()
        .map(|sheet| sheet.name.as_str())
        .collect();
    let evaluation = evaluate::run(&names, &grids, &spec.names);
    let mut workbook = Workbook::new();
    apply_properties(&mut workbook, &spec);
    for (name, target) in &spec.names {
        workbook
            .define_name(name, &format!("={}", target.trim_start_matches('=')))
            .map_err(xlsx_error(&format!("name {name}")))?;
    }
    for (index, (sheet, grid)) in spec.sheets.iter().zip(&grids).enumerate() {
        let table_areas = tables::areas(&sheet.name, &sheet.tables)?
            .into_iter()
            .map(|placed| placed.area)
            .collect();
        let plan = SheetPlan {
            index,
            sheet,
            grid,
            table_areas,
            palette: &palette,
            evaluation: &evaluation,
        };
        let worksheet = workbook.add_worksheet();
        fill_sheet(worksheet, &plan, &names)?;
    }
    let bytes = workbook
        .save_to_buffer()
        .map_err(|error| invalid(format!("the workbook could not be saved: {error}")))?;
    let mut findings: Vec<Finding> = grids
        .iter()
        .flat_map(|grid| grid.findings.clone())
        .collect();
    findings.extend(evaluation.findings.clone());
    findings.extend(compatibility(&spec.sheets, &grids));
    Ok(Written {
        bytes,
        summary: summary(&spec.sheets, &grids, &evaluation),
        findings,
        units: spec.sheets.len(),
    })
}

#[cfg(test)]
#[path = "create_tests.rs"]
mod tests;
