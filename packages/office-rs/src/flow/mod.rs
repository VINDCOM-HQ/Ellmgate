mod markdown;
mod numfmt;
mod spec;

pub(crate) use markdown::{inline_runs, markdown_blocks};
pub(crate) use spec::{parse_blocks, parse_document};

use crate::chart::Chart;
use crate::write::theme::Palette;

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct Run {
    pub text: String,
    pub bold: bool,
    pub italic: bool,
    pub code: bool,
    pub strike: bool,
    pub superscript: bool,
    pub subscript: bool,
    pub link: Option<String>,
    pub footnote: Option<String>,
    pub line_break: bool,
}

impl Run {
    pub(crate) fn plain(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Align {
    Left,
    Centre,
    Right,
    Justify,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ParaStyle {
    Normal,
    Lead,
    Note,
    Caption,
    Small,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Tone {
    Info,
    Warning,
    Success,
    Note,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TableLook {
    Grid,
    Striped,
    Minimal,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Width {
    Percent(f64),
    Millimetres(f64),
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ListItem {
    pub runs: Vec<Run>,
    pub checked: Option<bool>,
    pub children: Vec<Block>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Column {
    pub header: Vec<Run>,
    pub align: Option<Align>,
    pub width: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Kpi {
    pub label: String,
    pub value: String,
    pub delta: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Block {
    Heading {
        level: u8,
        runs: Vec<Run>,
    },
    Paragraph {
        runs: Vec<Run>,
        style: ParaStyle,
        align: Option<Align>,
    },
    List {
        ordered: bool,
        start: u32,
        items: Vec<ListItem>,
    },
    Table {
        columns: Vec<Column>,
        has_header: bool,
        rows: Vec<Vec<Vec<Run>>>,
        caption: Option<String>,
        look: TableLook,
    },
    Image {
        path: String,
        alt: String,
        width: Option<Width>,
        caption: Option<String>,
        align: Align,
    },
    Chart {
        chart: Chart,
        caption: Option<String>,
        width: Option<Width>,
    },
    Callout {
        tone: Tone,
        title: Option<String>,
        runs: Vec<Run>,
    },
    Quote {
        runs: Vec<Run>,
        attribution: Option<String>,
    },
    Code {
        text: String,
        language: Option<String>,
    },
    Kpis {
        items: Vec<Kpi>,
    },
    PageBreak,
    Rule,
    Toc,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Page {
    pub size_mm: (f64, f64),
    pub landscape: bool,
    pub margins_mm: [f64; 4],
}

impl Default for Page {
    fn default() -> Self {
        Self {
            size_mm: (210.0, 297.0),
            landscape: false,
            margins_mm: [25.4; 4],
        }
    }
}

impl Page {
    pub(crate) fn width_mm(&self) -> f64 {
        if self.landscape {
            self.size_mm.1
        } else {
            self.size_mm.0
        }
    }

    pub(crate) fn height_mm(&self) -> f64 {
        if self.landscape {
            self.size_mm.0
        } else {
            self.size_mm.1
        }
    }

    pub(crate) fn text_width_mm(&self) -> f64 {
        self.width_mm() - self.margins_mm[1] - self.margins_mm[3]
    }
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct Properties {
    pub title: Option<String>,
    pub subject: Option<String>,
    pub author: Option<String>,
    pub keywords: Option<String>,
    pub company: Option<String>,
    pub description: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct Band {
    pub left: String,
    pub centre: String,
    pub right: String,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct Cover {
    pub title: String,
    pub subtitle: Option<String>,
    pub author: Option<String>,
    pub organisation: Option<String>,
    pub date: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct TocSettings {
    pub depth: u8,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Document {
    pub palette: Palette,
    pub page: Page,
    pub properties: Properties,
    pub cover: Option<Cover>,
    pub toc: Option<TocSettings>,
    pub header: Option<Band>,
    pub footer: Option<Band>,
    pub blocks: Vec<Block>,
    pub footnotes: Vec<(String, Vec<Run>)>,
}

#[cfg(test)]
#[path = "flow_tests.rs"]
mod tests;
