use std::collections::{BTreeMap, HashMap};
use std::panic::{AssertUnwindSafe, catch_unwind};

use ironcalc_base::Model;
use ironcalc_base::cell::CellValue;
use ironcalc_base::types::CellType;

use crate::write::Finding;
use crate::write::xlsx::address::{self, Pos};
use crate::write::xlsx::cells::Content;
use crate::write::xlsx::formula::uses_structured_reference;
use crate::write::xlsx::grid::Grid;

#[derive(Debug, Clone, PartialEq)]
pub(super) enum Outcome {
    Number(f64),
    Text(String),
    Bool(bool),
    Error(String),
}

impl Outcome {
    pub(super) fn cached(&self) -> String {
        match self {
            Self::Number(number) => format!("{number}"),
            Self::Text(text) => text.clone(),
            Self::Bool(true) => String::from("TRUE"),
            Self::Bool(false) => String::from("FALSE"),
            Self::Error(code) => code.clone(),
        }
    }
}

#[derive(Debug, Default)]
pub(super) struct Evaluation {
    pub outcomes: HashMap<(usize, Pos), Outcome>,
    pub findings: Vec<Finding>,
    pub evaluated: usize,
    pub skipped: usize,
}

fn explain(code: &str) -> String {
    let reason = match code.trim_end_matches('!') {
        "#DIV/0" => "divides by zero; guard it with IF or IFERROR, or fix the divisor",
        "#REF" => "refers to a cell, sheet or range that does not exist",
        "#NAME?" | "#NAME" => {
            "uses a function or name the built-in check does not know; check the spelling and that every defined name exists (Excel still calculates newer functions when it opens the file)"
        }
        "#VALUE" => "mixes text and numbers or passes the wrong kind of argument",
        "#N/A" => "a lookup found no match",
        "#NUM" => "produces an invalid number",
        "#NULL" => "uses ranges that do not intersect",
        "#ERROR" => "could not be parsed; check brackets, commas and quotes",
        "#CIRC" => "is a circular reference",
        "#SPILL" => "cannot spill its results because cells are in the way",
        "#CALC" => "cannot calculate its result",
        _ => "returns an error",
    };
    format!("gives {code}: the formula {reason}")
}

fn seat(model: &mut Model<'_>, sheet: u32, at: Pos, content: &Content) -> Result<bool, String> {
    let row = i32::try_from(at.row + 1).map_err(|error| error.to_string())?;
    let col = i32::from(at.col) + 1;
    match content {
        Content::Blank => Ok(false),
        Content::Number(number) => model
            .update_cell_with_number(sheet, row, col, *number)
            .map(|()| false),
        Content::Text(text) => model
            .update_cell_with_text(sheet, row, col, text)
            .map(|()| false),
        Content::Bool(flag) => model
            .update_cell_with_bool(sheet, row, col, *flag)
            .map(|()| false),
        Content::Formula(formula) if uses_structured_reference(formula) => Ok(false),
        Content::Formula(formula) => model
            .update_cell_with_formula(sheet, row, col, format!("={formula}"))
            .map(|()| true),
    }
}

fn outcome(model: &Model<'_>, sheet: u32, at: Pos) -> Option<Outcome> {
    let row = i32::try_from(at.row + 1).ok()?;
    let col = i32::from(at.col) + 1;
    let kind = model.get_cell_type(sheet, row, col).ok()?;
    let value = model.get_cell_value_by_index(sheet, row, col).ok()?;
    Some(match (kind, value) {
        (CellType::ErrorValue, CellValue::String(code)) => Outcome::Error(code),
        (_, CellValue::Number(number)) => Outcome::Number(number),
        (_, CellValue::Boolean(flag)) => Outcome::Bool(flag),
        (_, CellValue::String(text)) => Outcome::Text(text),
        (_, CellValue::None) => Outcome::Text(String::new()),
    })
}

fn build_model<'a>(
    names: &[&str],
    grids: &[Grid],
    defined: &BTreeMap<String, String>,
) -> Result<(Model<'a>, Vec<(usize, Pos)>), String> {
    let mut model = Model::new_empty("workbook", "en", "UTC", "en")?;
    let mut formulas = Vec::new();
    for (index, name) in names.iter().enumerate() {
        if index == 0 {
            model.rename_sheet("Sheet1", name)?;
        } else {
            model.add_sheet(name)?;
        }
    }
    for (index, grid) in grids.iter().enumerate() {
        let sheet = u32::try_from(index).map_err(|error| error.to_string())?;
        for (at, cell) in &grid.cells {
            if seat(&mut model, sheet, *at, &cell.content)? {
                formulas.push((index, *at));
            }
        }
    }
    for (name, target) in defined {
        let bare = target.trim_start_matches('=');
        if model.new_defined_name(name, None, bare).is_err() {
            model.new_defined_name(name, None, &format!("={bare}"))?;
        }
    }
    model.evaluate();
    Ok((model, formulas))
}

pub(super) fn run(
    names: &[&str],
    grids: &[Grid],
    defined: &BTreeMap<String, String>,
) -> Evaluation {
    let total: usize = grids.iter().map(|grid| grid.formulas().count()).sum();
    if total == 0 {
        return Evaluation::default();
    }
    let built = catch_unwind(AssertUnwindSafe(|| build_model(names, grids, defined)));
    let (model, formulas) = match built {
        Ok(Ok(parts)) => parts,
        Ok(Err(reason)) => {
            return Evaluation {
                findings: vec![Finding::new(
                    "workbook",
                    format!(
                        "formulas were not checked because the built-in evaluator refused the workbook: {reason}"
                    ),
                )],
                skipped: total,
                ..Evaluation::default()
            };
        }
        Err(_) => {
            return Evaluation {
                findings: vec![Finding::new(
                    "workbook",
                    "formulas were not checked because the built-in evaluator stopped unexpectedly",
                )],
                skipped: total,
                ..Evaluation::default()
            };
        }
    };
    let mut evaluation = Evaluation {
        skipped: total - formulas.len(),
        ..Evaluation::default()
    };
    for (index, at) in formulas {
        let sheet = u32::try_from(index).unwrap_or(0);
        let Some(result) = outcome(&model, sheet, at) else {
            evaluation.skipped += 1;
            continue;
        };
        if let Outcome::Error(code) = &result {
            evaluation.findings.push(Finding::new(
                format!(
                    "{}!{}",
                    names.get(index).copied().unwrap_or("?"),
                    address::address(at)
                ),
                explain(code),
            ));
        }
        evaluation.evaluated += 1;
        evaluation.outcomes.insert((index, at), result);
    }
    evaluation
}
