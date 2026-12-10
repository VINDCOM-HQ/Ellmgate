use crate::error::{OfficeError, Result};

pub(crate) fn numbers(spec: &str, total: usize) -> Result<Vec<usize>> {
    let mut picked = Vec::new();
    for part in spec
        .split(',')
        .map(str::trim)
        .filter(|part| !part.is_empty())
    {
        let (start, end) = match part.split_once('-') {
            Some((start, end)) => (parse_number(start)?, parse_number(end)?),
            None => {
                let only = parse_number(part)?;
                (only, only)
            }
        };
        if start == 0 || end < start {
            return Err(OfficeError::Invalid(format!(
                "\"{part}\" is not a valid range; use numbers from 1, such as 2-4"
            )));
        }
        for number in start..=end.min(total) {
            if !picked.contains(&number) {
                picked.push(number);
            }
        }
    }
    if picked.is_empty() {
        return Err(OfficeError::Invalid(format!(
            "\"{spec}\" selects nothing; there are {total}"
        )));
    }
    Ok(picked)
}

fn parse_number(text: &str) -> Result<usize> {
    text.trim()
        .parse::<usize>()
        .map_err(|_| OfficeError::Invalid(format!("\"{text}\" is not a number in the range")))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CellRef {
    pub(crate) col: u32,
    pub(crate) row: u32,
}

pub(crate) fn column_index(letters: &str) -> Option<u32> {
    if letters.is_empty() || letters.len() > 3 {
        return None;
    }
    letters.chars().try_fold(0u32, |acc, ch| {
        ch.is_ascii_alphabetic()
            .then(|| acc * 26 + (ch.to_ascii_uppercase() as u32 - 'A' as u32 + 1))
    })
}

pub(crate) fn column_name(mut index: u32) -> String {
    let mut name = Vec::new();
    while index > 0 {
        let rem = (index - 1) % 26;
        name.push(char::from(b'A' + rem as u8));
        index = (index - 1) / 26;
    }
    name.iter().rev().collect()
}

pub(crate) fn parse_cell(text: &str) -> Option<CellRef> {
    let clean = text.replace('$', "");
    let split = clean.find(|ch: char| ch.is_ascii_digit())?;
    let (letters, digits) = clean.split_at(split);
    let col = column_index(letters)?;
    let row = digits.parse::<u32>().ok().filter(|row| *row > 0)?;
    Some(CellRef { col, row })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SheetRange {
    pub(crate) sheet: Option<String>,
    pub(crate) from: Option<CellRef>,
    pub(crate) to: Option<CellRef>,
}

impl SheetRange {
    pub(crate) fn contains(&self, cell: CellRef) -> bool {
        match (self.from, self.to) {
            (Some(from), Some(to)) => {
                cell.col >= from.col.min(to.col)
                    && cell.col <= from.col.max(to.col)
                    && cell.row >= from.row.min(to.row)
                    && cell.row <= from.row.max(to.row)
            }
            _ => true,
        }
    }
}

pub(crate) fn parse_sheet_range(spec: &str) -> Result<SheetRange> {
    let spec = spec.trim();
    let (sheet, cells) = match spec.rsplit_once('!') {
        Some((sheet, cells)) => (Some(unquote(sheet)), cells),
        None if parse_cell(spec.split(':').next().unwrap_or_default()).is_some() => (None, spec),
        None => (Some(unquote(spec)), ""),
    };
    if cells.is_empty() {
        return Ok(SheetRange {
            sheet,
            from: None,
            to: None,
        });
    }
    let (first, last) = cells.split_once(':').unwrap_or((cells, cells));
    let invalid = || {
        OfficeError::Invalid(format!(
            "\"{spec}\" is not a cell range; use a form like Sheet1!A1:H200"
        ))
    };
    let from = parse_cell(first).ok_or_else(invalid)?;
    let to = parse_cell(last).ok_or_else(invalid)?;
    Ok(SheetRange {
        sheet,
        from: Some(from),
        to: Some(to),
    })
}

fn unquote(sheet: &str) -> String {
    let trimmed = sheet.trim();
    trimmed
        .strip_prefix('\'')
        .and_then(|inner| inner.strip_suffix('\''))
        .map(|inner| inner.replace("''", "'"))
        .unwrap_or_else(|| trimmed.to_string())
}

#[cfg(test)]
#[path = "range_tests.rs"]
mod tests;
