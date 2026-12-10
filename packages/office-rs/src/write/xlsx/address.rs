use crate::read::range::{column_name, parse_cell};

pub(super) const MAX_ROWS: u32 = 1_048_576;
pub(super) const MAX_COLS: u16 = 16_384;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(super) struct Pos {
    pub row: u32,
    pub col: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Area {
    pub first: Pos,
    pub last: Pos,
}

impl Area {
    pub(super) fn rows(&self) -> u32 {
        self.last.row - self.first.row + 1
    }
}

pub(super) fn pos(text: &str) -> Option<Pos> {
    let cell = parse_cell(text.trim())?;
    let col = u16::try_from(cell.col).ok()?;
    if cell.row > MAX_ROWS || col > MAX_COLS || col == 0 {
        return None;
    }
    Some(Pos {
        row: cell.row - 1,
        col: col - 1,
    })
}

pub(super) fn address(at: Pos) -> String {
    format!("{}{}", column_name(u32::from(at.col) + 1), at.row + 1)
}

pub(super) fn area(text: &str) -> Option<Area> {
    let (first, last) = text.split_once(':').unwrap_or((text, text));
    let first = pos(first)?;
    let last = pos(last)?;
    Some(Area {
        first: Pos {
            row: first.row.min(last.row),
            col: first.col.min(last.col),
        },
        last: Pos {
            row: first.row.max(last.row),
            col: first.col.max(last.col),
        },
    })
}

pub(super) fn area_text(area: Area) -> String {
    if area.first == area.last {
        address(area.first)
    } else {
        format!("{}:{}", address(area.first), address(area.last))
    }
}

pub(super) fn split_sheet(text: &str) -> (Option<String>, &str) {
    let trimmed = text.trim().trim_start_matches('=');
    match trimmed.rsplit_once('!') {
        Some((sheet, cells)) => {
            let sheet = sheet.trim();
            let name = sheet
                .strip_prefix('\'')
                .and_then(|inner| inner.strip_suffix('\''))
                .map(|inner| inner.replace("''", "'"))
                .unwrap_or_else(|| sheet.to_string());
            (Some(name), cells)
        }
        None => (None, trimmed),
    }
}

#[cfg(test)]
#[path = "address_tests.rs"]
mod tests;
