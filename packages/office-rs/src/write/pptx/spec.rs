use serde_json::{Map, Value};

use crate::chart::{self, Chart};
use crate::error::Result;
use crate::flow::{Block, Kpi, ListItem, Run, inline_runs, markdown_blocks};
use crate::write::invalid;
use crate::write::theme::{self, Palette};

pub(super) const LAYOUT_NAMES: &str = "title, section, content, agenda, twoColumn, comparison, imageLeft, imageRight, fullImage, chart, table, kpis, quote, closing, blank";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Layout {
    Title,
    Section,
    Content,
    Agenda,
    TwoColumn,
    Comparison,
    ImageLeft,
    ImageRight,
    FullImage,
    Chart,
    Table,
    Kpis,
    Quote,
    Closing,
    Blank,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) enum Bullet {
    None,
    Dot,
    Number(u32),
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct Para {
    pub level: u8,
    pub runs: Vec<Run>,
    pub bullet: Bullet,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct Picture {
    pub path: String,
    pub alt: String,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct Grid {
    pub header: Vec<Vec<Run>>,
    pub rows: Vec<Vec<Vec<Run>>>,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) enum Panel {
    Text(Vec<Para>),
    Picture(Picture),
    Chart(Chart),
    Table(Grid),
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct Slide {
    pub layout: Layout,
    pub title: Option<Vec<Run>>,
    pub subtitle: Option<Vec<Run>>,
    pub body: Vec<Para>,
    pub left: Option<Panel>,
    pub right: Option<Panel>,
    pub left_title: Option<String>,
    pub right_title: Option<String>,
    pub picture: Option<Picture>,
    pub chart: Option<Chart>,
    pub table: Option<Grid>,
    pub kpis: Vec<Kpi>,
    pub items: Vec<String>,
    pub quote: Option<String>,
    pub attribution: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct Deck {
    pub palette: Palette,
    pub wide: bool,
    pub footer: Option<String>,
    pub numbers: bool,
    pub title: Option<String>,
    pub author: Option<String>,
    pub subject: Option<String>,
    pub slides: Vec<Slide>,
}

const SLIDE_KEYS: [&str; 18] = [
    "layout",
    "title",
    "subtitle",
    "body",
    "left",
    "right",
    "leftTitle",
    "rightTitle",
    "image",
    "chart",
    "table",
    "kpis",
    "items",
    "quote",
    "attribution",
    "notes",
    "content",
    "hidden",
];

fn text(object: &Map<String, Value>, key: &str, at: &str) -> Result<Option<String>> {
    match object.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => Ok(Some(text.clone())),
        Some(Value::Number(number)) => Ok(Some(number.to_string())),
        Some(_) => Err(invalid(format!("{at}.{key}: must be text"))),
    }
}

fn flatten_items(items: &[ListItem], ordered: bool, start: u32, level: u8, out: &mut Vec<Para>) {
    for (index, item) in items.iter().enumerate() {
        let mut runs = item.runs.clone();
        if let Some(done) = item.checked {
            runs.insert(0, Run::plain(if done { "\u{2612} " } else { "\u{2610} " }));
        }
        out.push(Para {
            level,
            runs,
            bullet: if ordered {
                Bullet::Number(start + u32::try_from(index).unwrap_or(0))
            } else {
                Bullet::Dot
            },
        });
        for child in &item.children {
            if let Block::List {
                ordered,
                start,
                items,
            } = child
            {
                flatten_items(items, *ordered, *start, level.saturating_add(1).min(4), out);
            }
        }
    }
}

pub(super) fn paragraphs(markdown: &str) -> Vec<Para> {
    let mut footnotes = Vec::new();
    let mut out = Vec::new();
    for block in markdown_blocks(markdown, &mut footnotes) {
        match block {
            Block::Paragraph { runs, .. }
            | Block::Quote { runs, .. }
            | Block::Callout { runs, .. } => out.push(Para {
                level: 0,
                runs,
                bullet: Bullet::None,
            }),
            Block::Heading { runs, .. } => out.push(Para {
                level: 0,
                runs: runs
                    .into_iter()
                    .map(|run| Run { bold: true, ..run })
                    .collect(),
                bullet: Bullet::None,
            }),
            Block::List {
                ordered,
                start,
                items,
            } => flatten_items(&items, ordered, start, 0, &mut out),
            Block::Code { text, .. } => out.extend(text.lines().map(|line| Para {
                level: 0,
                runs: vec![Run {
                    code: true,
                    ..Run::plain(line)
                }],
                bullet: Bullet::None,
            })),
            _ => {}
        }
    }
    out
}

fn picture(value: &Value, at: &str) -> Result<Picture> {
    match value {
        Value::String(path) => Ok(Picture {
            path: path.clone(),
            alt: String::new(),
        }),
        Value::Object(object) => {
            if let Some(unknown) = object
                .keys()
                .find(|key| !["path", "alt"].contains(&key.as_str()))
            {
                return Err(invalid(format!(
                    "{at}: unknown image field \"{unknown}\"; use path and alt"
                )));
            }
            Ok(Picture {
                path: text(object, "path", at)?
                    .ok_or_else(|| invalid(format!("{at}: an image needs path")))?,
                alt: text(object, "alt", at)?.unwrap_or_default(),
            })
        }
        _ => Err(invalid(format!(
            "{at}: an image is {{\"path\": …, \"alt\": …}}"
        ))),
    }
}

fn cell(value: &Value) -> Vec<Run> {
    match value {
        Value::String(text) => inline_runs(text),
        Value::Null => Vec::new(),
        other => vec![Run::plain(other.to_string())],
    }
}

fn grid(value: &Value, at: &str) -> Result<Grid> {
    let (header, rows) = match value {
        Value::Array(rows) => (None, rows.clone()),
        Value::Object(object) => (
            object.get("header").and_then(Value::as_array).cloned(),
            object
                .get("rows")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
        ),
        _ => {
            return Err(invalid(format!(
                "{at}: a table is {{\"rows\": [[…]]}}, with the header as the first row"
            )));
        }
    };
    let rows: Vec<Vec<Value>> = rows
        .iter()
        .map(|row| {
            row.as_array()
                .cloned()
                .ok_or_else(|| invalid(format!("{at}: each row is an array of cells")))
        })
        .collect::<Result<_>>()?;
    let (header, body) = match header {
        Some(header) => (header, rows.as_slice()),
        None => match rows.split_first() {
            Some((first, rest)) => (first.clone(), rest),
            None => return Err(invalid(format!("{at}: the table has no rows"))),
        },
    };
    Ok(Grid {
        header: header.iter().map(cell).collect(),
        rows: body
            .iter()
            .map(|row| row.iter().map(cell).collect())
            .collect(),
    })
}

fn panel(value: &Value, at: &str) -> Result<Panel> {
    match value {
        Value::String(markdown) => Ok(Panel::Text(paragraphs(markdown))),
        Value::Object(object) if object.contains_key("image") => Ok(Panel::Picture(picture(
            &object["image"],
            &format!("{at}.image"),
        )?)),
        Value::Object(object) if object.contains_key("chart") => Ok(Panel::Chart(chart::parse(
            &object["chart"],
            &format!("{at}.chart"),
        )?)),
        Value::Object(object) if object.contains_key("table") => Ok(Panel::Table(grid(
            &object["table"],
            &format!("{at}.table"),
        )?)),
        _ => Err(invalid(format!(
            "{at}: a column is Markdown text, or {{\"image\": …}}, {{\"chart\": …}} or {{\"table\": …}}"
        ))),
    }
}

fn layout_named(name: &str) -> Option<Layout> {
    Some(match name {
        "title" => Layout::Title,
        "section" => Layout::Section,
        "content" => Layout::Content,
        "agenda" => Layout::Agenda,
        "twoColumn" => Layout::TwoColumn,
        "comparison" => Layout::Comparison,
        "imageLeft" => Layout::ImageLeft,
        "imageRight" => Layout::ImageRight,
        "fullImage" => Layout::FullImage,
        "chart" => Layout::Chart,
        "table" => Layout::Table,
        "kpis" => Layout::Kpis,
        "quote" => Layout::Quote,
        "closing" => Layout::Closing,
        "blank" => Layout::Blank,
        _ => return None,
    })
}

fn legacy_content(
    items: &[Value],
    at: &str,
    body: &mut Vec<Para>,
    table: &mut Option<Grid>,
) -> Result<()> {
    for (index, item) in items.iter().enumerate() {
        let place = format!("{at}.content[{index}]");
        let object = item
            .as_object()
            .ok_or_else(|| invalid(format!("{place}: content items are objects")))?;
        match object.get("type").and_then(Value::as_str).unwrap_or("text") {
            "bullets" => body.extend(
                object
                    .get("items")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .map(|item| Para {
                        level: 0,
                        runs: inline_runs(item),
                        bullet: Bullet::Dot,
                    }),
            ),
            "table" => *table = Some(grid(object.get("rows").unwrap_or(&Value::Null), &place)?),
            _ => body.push(Para {
                level: 0,
                runs: inline_runs(&text(object, "text", &place)?.unwrap_or_default()),
                bullet: Bullet::None,
            }),
        }
    }
    Ok(())
}

fn slide(value: &Value, index: usize) -> Result<Slide> {
    let at = format!("slides[{index}]");
    let object = value
        .as_object()
        .ok_or_else(|| invalid(format!("{at}: a slide is an object")))?;
    if let Some(unknown) = object
        .keys()
        .find(|key| !SLIDE_KEYS.contains(&key.as_str()))
    {
        return Err(invalid(format!(
            "{at}: unknown field \"{unknown}\"; slides take {}",
            SLIDE_KEYS[..16].join(", ")
        )));
    }
    let mut body = text(object, "body", &at)?
        .map(|markdown| paragraphs(&markdown))
        .unwrap_or_default();
    let mut table = object
        .get("table")
        .map(|value| grid(value, &format!("{at}.table")))
        .transpose()?;
    if let Some(items) = object.get("content").and_then(Value::as_array) {
        legacy_content(items, &at, &mut body, &mut table)?;
    }
    let chart = object
        .get("chart")
        .map(|value| chart::parse(value, &format!("{at}.chart")))
        .transpose()?;
    let picture = object
        .get("image")
        .map(|value| picture(value, &format!("{at}.image")))
        .transpose()?;
    let layout = match text(object, "layout", &at)? {
        Some(name) => layout_named(&name).ok_or_else(|| {
            invalid(format!(
                "{at}.layout: \"{name}\" is not a layout; use {LAYOUT_NAMES}"
            ))
        })?,
        None if index == 0 && body.is_empty() && table.is_none() && chart.is_none() => {
            Layout::Title
        }
        None if table.is_some() => Layout::Table,
        None if chart.is_some() => Layout::Chart,
        None if picture.is_some() => Layout::ImageRight,
        None => Layout::Content,
    };
    let kpis = match object.get("kpis").and_then(Value::as_array) {
        Some(items) => items
            .iter()
            .enumerate()
            .map(|(number, item)| {
                let place = format!("{at}.kpis[{number}]");
                let item = item.as_object().ok_or_else(|| {
                    invalid(format!("{place}: a figure is {{label, value, delta}}"))
                })?;
                Ok(Kpi {
                    label: text(item, "label", &place)?.unwrap_or_default(),
                    value: text(item, "value", &place)?.unwrap_or_default(),
                    delta: text(item, "delta", &place)?,
                })
            })
            .collect::<Result<_>>()?,
        None => Vec::new(),
    };
    Ok(Slide {
        layout,
        title: text(object, "title", &at)?.map(|title| inline_runs(&title)),
        subtitle: text(object, "subtitle", &at)?.map(|subtitle| inline_runs(&subtitle)),
        body,
        left: object
            .get("left")
            .map(|value| panel(value, &format!("{at}.left")))
            .transpose()?,
        right: object
            .get("right")
            .map(|value| panel(value, &format!("{at}.right")))
            .transpose()?,
        left_title: text(object, "leftTitle", &at)?,
        right_title: text(object, "rightTitle", &at)?,
        picture,
        chart,
        table,
        kpis,
        items: object
            .get("items")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default(),
        quote: text(object, "quote", &at)?,
        attribution: text(object, "attribution", &at)?,
        notes: text(object, "notes", &at)?,
    })
}

pub(super) fn parse(spec: &Value) -> Result<Deck> {
    let root = spec
        .as_object()
        .ok_or_else(|| invalid("spec: the deck must be an object"))?;
    let allowed = [
        "format",
        "mode",
        "theme",
        "size",
        "footer",
        "slideNumbers",
        "properties",
        "slides",
    ];
    if let Some(unknown) = root.keys().find(|key| !allowed.contains(&key.as_str())) {
        return Err(invalid(format!(
            "spec: unknown field \"{unknown}\"; use {}",
            allowed.join(", ")
        )));
    }
    let slides = root
        .get("slides")
        .and_then(Value::as_array)
        .filter(|slides| !slides.is_empty())
        .ok_or_else(|| invalid("spec.slides: a deck needs at least one slide"))?;
    if slides.len() > 200 {
        return Err(invalid("spec.slides: at most 200 slides in one call"));
    }
    let wide = match root.get("size").and_then(Value::as_str) {
        None | Some("16:9") => true,
        Some("4:3") => false,
        Some(other) => {
            return Err(invalid(format!(
                "spec.size: \"{other}\" is not 16:9 or 4:3"
            )));
        }
    };
    let properties = root.get("properties").and_then(Value::as_object);
    let property = |key: &str| {
        properties
            .and_then(|object| object.get(key))
            .and_then(Value::as_str)
            .map(str::to_string)
    };
    Ok(Deck {
        palette: theme::palette(root.get("theme").and_then(Value::as_str))?,
        wide,
        footer: root
            .get("footer")
            .and_then(Value::as_str)
            .map(str::to_string),
        numbers: root
            .get("slideNumbers")
            .and_then(Value::as_bool)
            .unwrap_or(true),
        title: property("title"),
        author: property("author"),
        subject: property("subject"),
        slides: slides
            .iter()
            .enumerate()
            .map(|(index, value)| slide(value, index))
            .collect::<Result<_>>()?,
    })
}

pub(super) fn pictures(deck: &Deck) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    for slide in &deck.slides {
        let panels = [&slide.left, &slide.right];
        let from_panels = panels
            .into_iter()
            .flatten()
            .filter_map(|panel| match panel {
                Panel::Picture(picture) => Some(picture.path.clone()),
                _ => None,
            });
        for path in slide
            .picture
            .iter()
            .map(|picture| picture.path.clone())
            .chain(from_panels)
        {
            if !found.contains(&path) {
                found.push(path);
            }
        }
    }
    found
}
