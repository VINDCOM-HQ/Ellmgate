use serde_json::{Map, Value};

use crate::chart;
use crate::error::Result;
use crate::flow::numfmt::format_number;
use crate::flow::{
    Align, Band, Block, Column, Cover, Document, Kpi, ListItem, Page, ParaStyle, Properties, Run,
    TableLook, TocSettings, Tone, Width, inline_runs, markdown_blocks,
};
use crate::write::invalid;
use crate::write::theme;

const DOCUMENT_KEYS: [&str; 12] = [
    "format",
    "mode",
    "theme",
    "page",
    "properties",
    "cover",
    "toc",
    "header",
    "footer",
    "content",
    "paragraphs",
    "pages",
];
const BLOCK_TYPES: &str = "heading, paragraph, list, table, image, chart, callout, quote, code, kpis, pageBreak, rule, toc";

type Footnotes = Vec<(String, Vec<Run>)>;

fn object<'a>(value: &'a Value, at: &str, what: &str) -> Result<&'a Map<String, Value>> {
    value
        .as_object()
        .ok_or_else(|| invalid(format!("{at}: {what} must be an object")))
}

fn allow(object: &Map<String, Value>, keys: &[&str], at: &str) -> Result<()> {
    match object.keys().find(|key| !keys.contains(&key.as_str())) {
        Some(unknown) => Err(invalid(format!(
            "{at}: unknown field \"{unknown}\"; this block takes {}",
            keys.join(", ")
        ))),
        None => Ok(()),
    }
}

fn text(object: &Map<String, Value>, key: &str, at: &str) -> Result<Option<String>> {
    match object.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => Ok(Some(text.clone())),
        Some(Value::Number(number)) => Ok(Some(number.to_string())),
        Some(_) => Err(invalid(format!("{at}.{key}: must be text"))),
    }
}

fn required_text(object: &Map<String, Value>, key: &str, at: &str) -> Result<String> {
    text(object, key, at)?.ok_or_else(|| invalid(format!("{at}: needs {key}")))
}

fn align(value: Option<String>, at: &str) -> Result<Option<Align>> {
    value
        .map(|name| match name.to_ascii_lowercase().as_str() {
            "left" => Ok(Align::Left),
            "centre" | "center" => Ok(Align::Centre),
            "right" => Ok(Align::Right),
            "justify" | "justified" => Ok(Align::Justify),
            other => Err(invalid(format!(
                "{at}.align: \"{other}\" is not left, centre, right or justify"
            ))),
        })
        .transpose()
}

fn width(value: Option<&Value>, at: &str) -> Result<Option<Width>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(number)) => {
            let millimetres = number.as_f64().unwrap_or(0.0);
            if !(5.0..=1000.0).contains(&millimetres) {
                return Err(invalid(format!(
                    "{at}.width: give millimetres between 5 and 1000, or a percentage such as \"60%\""
                )));
            }
            Ok(Some(Width::Millimetres(millimetres)))
        }
        Some(Value::String(text)) => {
            let percent = text
                .trim()
                .strip_suffix('%')
                .and_then(|number| number.trim().parse::<f64>().ok())
                .filter(|percent| (1.0..=100.0).contains(percent))
                .ok_or_else(|| {
                    invalid(format!(
                        "{at}.width: \"{text}\" is not a percentage such as \"60%\""
                    ))
                })?;
            Ok(Some(Width::Percent(percent)))
        }
        Some(_) => Err(invalid(format!(
            "{at}.width: give a percentage such as \"60%\" or millimetres"
        ))),
    }
}

fn cell_runs(value: &Value, format: Option<&str>) -> Vec<Run> {
    match value {
        Value::Null => Vec::new(),
        Value::String(text) => inline_runs(text),
        Value::Number(number) => vec![Run::plain(format_number(
            number.as_f64().unwrap_or(0.0),
            format,
        ))],
        Value::Bool(flag) => vec![Run::plain(if *flag { "Yes" } else { "No" })],
        other => vec![Run::plain(other.to_string())],
    }
}

fn list_items(values: &[Value], at: &str) -> Result<Vec<ListItem>> {
    values
        .iter()
        .enumerate()
        .map(|(index, value)| {
            let place = format!("{at}.items[{index}]");
            match value {
                Value::String(item) => Ok(ListItem {
                    runs: inline_runs(item),
                    checked: None,
                    children: Vec::new(),
                }),
                Value::Object(item) => {
                    allow(item, &["text", "items", "checked", "ordered"], &place)?;
                    let children = match item.get("items").and_then(Value::as_array) {
                        Some(nested) => vec![Block::List {
                            ordered: item
                                .get("ordered")
                                .and_then(Value::as_bool)
                                .unwrap_or(false),
                            start: 1,
                            items: list_items(nested, &place)?,
                        }],
                        None => Vec::new(),
                    };
                    Ok(ListItem {
                        runs: inline_runs(&text(item, "text", &place)?.unwrap_or_default()),
                        checked: item.get("checked").and_then(Value::as_bool),
                        children,
                    })
                }
                _ => Err(invalid(format!(
                    "{place}: a list item is text or {{\"text\": …, \"items\": […]}}"
                ))),
            }
        })
        .collect()
}

fn table_block(block: &Map<String, Value>, at: &str) -> Result<Block> {
    allow(
        block,
        &[
            "type",
            "columns",
            "header",
            "rows",
            "caption",
            "style",
            "headerRow",
        ],
        at,
    )?;
    let rows: Vec<&Vec<Value>> = block
        .get("rows")
        .and_then(Value::as_array)
        .ok_or_else(|| {
            invalid(format!(
                "{at}: a table needs rows, an array of rows of cells"
            ))
        })?
        .iter()
        .enumerate()
        .map(|(index, row)| {
            row.as_array()
                .ok_or_else(|| invalid(format!("{at}.rows[{index}]: a row is an array of cells")))
        })
        .collect::<Result<_>>()?;
    let mut formats: Vec<Option<String>> = Vec::new();
    let mut columns: Vec<Column> = match block.get("columns").and_then(Value::as_array) {
        Some(defs) => defs
            .iter()
            .enumerate()
            .map(|(index, def)| {
                let place = format!("{at}.columns[{index}]");
                let def = object(def, &place, "a column")?;
                allow(def, &["header", "align", "width", "format"], &place)?;
                formats.push(text(def, "format", &place)?);
                Ok(Column {
                    header: inline_runs(&text(def, "header", &place)?.unwrap_or_default()),
                    align: align(text(def, "align", &place)?, &place)?,
                    width: def
                        .get("width")
                        .and_then(Value::as_f64)
                        .filter(|width| *width > 0.0),
                })
            })
            .collect::<Result<_>>()?,
        None => Vec::new(),
    };
    if columns.is_empty()
        && let Some(header) = block.get("header").and_then(Value::as_array)
    {
        columns = header
            .iter()
            .map(|value| Column {
                header: cell_runs(value, None),
                align: None,
                width: None,
            })
            .collect();
    }
    let mut body = rows.as_slice();
    let header_from_rows = columns.is_empty()
        && block
            .get("headerRow")
            .and_then(Value::as_bool)
            .unwrap_or(true);
    if header_from_rows && let Some((first, rest)) = body.split_first() {
        columns = first
            .iter()
            .map(|value| Column {
                header: cell_runs(value, None),
                align: None,
                width: None,
            })
            .collect();
        body = rest;
    }
    let rows: Vec<Vec<Vec<Run>>> = body
        .iter()
        .map(|row| {
            row.iter()
                .enumerate()
                .map(|(index, cell)| cell_runs(cell, formats.get(index).and_then(Option::as_deref)))
                .collect()
        })
        .collect();
    for (index, column) in columns.iter_mut().enumerate() {
        let numeric = !rows.is_empty()
            && body.iter().all(|row| match row.get(index) {
                Some(Value::Number(_)) | None | Some(Value::Null) => true,
                Some(Value::String(text)) => text
                    .trim()
                    .trim_start_matches(['$', '-', '('])
                    .replace([',', '%', ')'], "")
                    .parse::<f64>()
                    .is_ok(),
                _ => false,
            });
        if column.align.is_none() && numeric {
            column.align = Some(Align::Right);
        }
    }
    let look = match text(block, "style", at)?.as_deref() {
        None | Some("striped") => TableLook::Striped,
        Some("grid") => TableLook::Grid,
        Some("minimal") => TableLook::Minimal,
        Some(other) => {
            return Err(invalid(format!(
                "{at}.style: \"{other}\" is not striped, grid or minimal"
            )));
        }
    };
    Ok(Block::Table {
        has_header: !columns.is_empty() && columns.iter().any(|column| !column.header.is_empty()),
        columns,
        rows,
        caption: text(block, "caption", at)?,
        look,
    })
}

fn typed_block(block: &Map<String, Value>, at: &str) -> Result<Block> {
    let kind = text(block, "type", at)?.unwrap_or_else(|| String::from("paragraph"));
    match kind.as_str() {
        "heading" => {
            allow(block, &["type", "level", "text"], at)?;
            let level = block.get("level").and_then(Value::as_u64).unwrap_or(1);
            if !(1..=6).contains(&level) {
                return Err(invalid(format!("{at}.level: a heading level is 1 to 6")));
            }
            Ok(Block::Heading {
                level: u8::try_from(level).unwrap_or(1),
                runs: inline_runs(&required_text(block, "text", at)?),
            })
        }
        "paragraph" | "text" => {
            allow(
                block,
                &["type", "text", "style", "align", "fontSize", "bold"],
                at,
            )?;
            let style = match text(block, "style", at)?.as_deref() {
                None | Some("normal") => ParaStyle::Normal,
                Some("lead") => ParaStyle::Lead,
                Some("note") => ParaStyle::Note,
                Some("caption") => ParaStyle::Caption,
                Some("small") => ParaStyle::Small,
                Some(other) => {
                    return Err(invalid(format!(
                        "{at}.style: \"{other}\" is not normal, lead, note, caption or small"
                    )));
                }
            };
            let mut runs = inline_runs(&text(block, "text", at)?.unwrap_or_default());
            if block.get("bold").and_then(Value::as_bool) == Some(true) {
                runs.iter_mut().for_each(|run| run.bold = true);
            }
            Ok(Block::Paragraph {
                runs,
                style,
                align: align(text(block, "align", at)?, at)?,
            })
        }
        "list" | "bullets" => {
            allow(block, &["type", "ordered", "start", "items"], at)?;
            let items = block
                .get("items")
                .and_then(Value::as_array)
                .ok_or_else(|| invalid(format!("{at}: a list needs items")))?;
            Ok(Block::List {
                ordered: block
                    .get("ordered")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                start: block
                    .get("start")
                    .and_then(Value::as_u64)
                    .and_then(|start| u32::try_from(start).ok())
                    .unwrap_or(1),
                items: list_items(items, at)?,
            })
        }
        "table" => table_block(block, at),
        "image" => {
            allow(
                block,
                &["type", "path", "alt", "width", "caption", "align"],
                at,
            )?;
            Ok(Block::Image {
                path: required_text(block, "path", at)?,
                alt: text(block, "alt", at)?.unwrap_or_default(),
                width: width(block.get("width"), at)?,
                caption: text(block, "caption", at)?,
                align: align(text(block, "align", at)?, at)?.unwrap_or(Align::Centre),
            })
        }
        "chart" => {
            allow(block, &["type", "chart", "caption", "width"], at)?;
            let spec = block
                .get("chart")
                .ok_or_else(|| invalid(format!("{at}: a chart block needs chart")))?;
            Ok(Block::Chart {
                chart: chart::parse(spec, &format!("{at}.chart"))?,
                caption: text(block, "caption", at)?,
                width: width(block.get("width"), at)?,
            })
        }
        "callout" => {
            allow(block, &["type", "tone", "title", "text"], at)?;
            let tone = match text(block, "tone", at)?.as_deref() {
                None | Some("info") => Tone::Info,
                Some("warning") => Tone::Warning,
                Some("success") => Tone::Success,
                Some("note") => Tone::Note,
                Some(other) => {
                    return Err(invalid(format!(
                        "{at}.tone: \"{other}\" is not info, warning, success or note"
                    )));
                }
            };
            Ok(Block::Callout {
                tone,
                title: text(block, "title", at)?,
                runs: inline_runs(&required_text(block, "text", at)?),
            })
        }
        "quote" => {
            allow(block, &["type", "text", "attribution"], at)?;
            Ok(Block::Quote {
                runs: inline_runs(&required_text(block, "text", at)?),
                attribution: text(block, "attribution", at)?,
            })
        }
        "code" => {
            allow(block, &["type", "code", "language"], at)?;
            Ok(Block::Code {
                text: required_text(block, "code", at)?,
                language: text(block, "language", at)?,
            })
        }
        "kpis" => {
            allow(block, &["type", "items"], at)?;
            let items = block
                .get("items")
                .and_then(Value::as_array)
                .ok_or_else(|| invalid(format!("{at}: kpis needs items")))?;
            if items.is_empty() || items.len() > 6 {
                return Err(invalid(format!("{at}.items: give between 1 and 6 figures")));
            }
            Ok(Block::Kpis {
                items: items
                    .iter()
                    .enumerate()
                    .map(|(index, item)| {
                        let place = format!("{at}.items[{index}]");
                        let item = object(item, &place, "a figure")?;
                        allow(item, &["label", "value", "delta"], &place)?;
                        Ok(Kpi {
                            label: required_text(item, "label", &place)?,
                            value: required_text(item, "value", &place)?,
                            delta: text(item, "delta", &place)?,
                        })
                    })
                    .collect::<Result<_>>()?,
            })
        }
        "pageBreak" | "page-break" => {
            allow(block, &["type"], at)?;
            Ok(Block::PageBreak)
        }
        "rule" => {
            allow(block, &["type"], at)?;
            Ok(Block::Rule)
        }
        "toc" => {
            allow(block, &["type"], at)?;
            Ok(Block::Toc)
        }
        other => Err(invalid(format!(
            "{at}.type: \"{other}\" is not a block type; use {BLOCK_TYPES}, or give Markdown text"
        ))),
    }
}

pub(crate) fn parse_blocks(
    content: &[Value],
    at: &str,
    footnotes: &mut Footnotes,
) -> Result<Vec<Block>> {
    let mut blocks = Vec::new();
    for (index, item) in content.iter().enumerate() {
        let place = format!("{at}[{index}]");
        match item {
            Value::String(markdown) => blocks.extend(markdown_blocks(markdown, footnotes)),
            Value::Object(block) => blocks.push(typed_block(block, &place)?),
            _ => {
                return Err(invalid(format!(
                    "{place}: a block is Markdown text or an object with type"
                )));
            }
        }
    }
    Ok(blocks)
}

fn page(value: Option<&Value>) -> Result<Page> {
    let Some(value) = value else {
        return Ok(Page::default());
    };
    let spec = object(value, "page", "page")?;
    allow(spec, &["size", "orientation", "margins"], "page")?;
    let size_mm = match text(spec, "size", "page")?
        .as_deref()
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        None | Some("a4") => (210.0, 297.0),
        Some("letter") => (215.9, 279.4),
        Some("legal") => (215.9, 355.6),
        Some("a3") => (297.0, 420.0),
        Some("a5") => (148.0, 210.0),
        Some(_) => {
            return Err(invalid(format!(
                "page.size: \"{}\" is not A4, A3, A5, Letter or Legal",
                text(spec, "size", "page")?.unwrap_or_default()
            )));
        }
    };
    let landscape = match text(spec, "orientation", "page")?.as_deref() {
        None | Some("portrait") => false,
        Some("landscape") => true,
        Some(other) => {
            return Err(invalid(format!(
                "page.orientation: \"{other}\" is not portrait or landscape"
            )));
        }
    };
    let margins_mm = match spec.get("margins") {
        None | Some(Value::Null) => [25.4; 4],
        Some(Value::Number(number)) => [number.as_f64().unwrap_or(25.4).clamp(5.0, 80.0); 4],
        Some(Value::Object(sides)) => {
            allow(sides, &["top", "right", "bottom", "left"], "page.margins")?;
            let side = |key: &str| {
                sides
                    .get(key)
                    .and_then(Value::as_f64)
                    .unwrap_or(25.4)
                    .clamp(5.0, 80.0)
            };
            [side("top"), side("right"), side("bottom"), side("left")]
        }
        Some(_) => {
            return Err(invalid(
                "page.margins: give millimetres, or {top, right, bottom, left}",
            ));
        }
    };
    Ok(Page {
        size_mm,
        landscape,
        margins_mm,
    })
}

fn band(value: Option<&Value>, at: &str) -> Result<Option<Band>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(right)) => Ok(Some(Band {
            right: right.clone(),
            ..Band::default()
        })),
        Some(Value::Object(spec)) => {
            allow(spec, &["left", "centre", "center", "right"], at)?;
            Ok(Some(Band {
                left: text(spec, "left", at)?.unwrap_or_default(),
                centre: text(spec, "centre", at)?
                    .or(text(spec, "center", at)?)
                    .unwrap_or_default(),
                right: text(spec, "right", at)?.unwrap_or_default(),
            }))
        }
        Some(_) => Err(invalid(format!(
            "{at}: give text, or {{left, centre, right}}"
        ))),
    }
}

fn properties(value: Option<&Value>) -> Result<Properties> {
    let Some(value) = value else {
        return Ok(Properties::default());
    };
    let spec = object(value, "properties", "properties")?;
    allow(
        spec,
        &[
            "title",
            "subject",
            "author",
            "keywords",
            "company",
            "description",
        ],
        "properties",
    )?;
    Ok(Properties {
        title: text(spec, "title", "properties")?,
        subject: text(spec, "subject", "properties")?,
        author: text(spec, "author", "properties")?,
        keywords: text(spec, "keywords", "properties")?,
        company: text(spec, "company", "properties")?,
        description: text(spec, "description", "properties")?,
    })
}

fn cover(value: Option<&Value>) -> Result<Option<Cover>> {
    match value {
        None | Some(Value::Null) | Some(Value::Bool(false)) => Ok(None),
        Some(value) => {
            let spec = object(value, "cover", "cover")?;
            allow(
                spec,
                &["title", "subtitle", "author", "organisation", "date"],
                "cover",
            )?;
            Ok(Some(Cover {
                title: required_text(spec, "title", "cover")?,
                subtitle: text(spec, "subtitle", "cover")?,
                author: text(spec, "author", "cover")?,
                organisation: text(spec, "organisation", "cover")?,
                date: text(spec, "date", "cover")?,
            }))
        }
    }
}

fn toc(value: Option<&Value>) -> Result<Option<TocSettings>> {
    match value {
        None | Some(Value::Null) | Some(Value::Bool(false)) => Ok(None),
        Some(Value::Bool(true)) => Ok(Some(TocSettings { depth: 3 })),
        Some(Value::Object(spec)) => {
            allow(spec, &["depth"], "toc")?;
            let depth = spec
                .get("depth")
                .and_then(Value::as_u64)
                .unwrap_or(3)
                .clamp(1, 6);
            Ok(Some(TocSettings {
                depth: u8::try_from(depth).unwrap_or(3),
            }))
        }
        Some(_) => Err(invalid("toc: give true, or {depth: 1-6}")),
    }
}

pub(crate) fn parse_document(spec: &Value) -> Result<Document> {
    let root = object(spec, "spec", "the spec")?;
    if let Some(unknown) = root
        .keys()
        .find(|key| !DOCUMENT_KEYS.contains(&key.as_str()))
    {
        return Err(invalid(format!(
            "spec: unknown field \"{unknown}\"; use {}",
            DOCUMENT_KEYS[..10].join(", ")
        )));
    }
    let mut content = root
        .get("content")
        .or_else(|| root.get("paragraphs"))
        .map(|value| {
            value.as_array().cloned().ok_or_else(|| {
                invalid("content: give an array of blocks (Markdown text or typed objects)")
            })
        })
        .transpose()?
        .unwrap_or_default();
    if content.is_empty()
        && let Some(pages) = root.get("pages").and_then(Value::as_array)
    {
        for (index, page) in pages.iter().enumerate() {
            if index > 0 {
                content.push(serde_json::json!({ "type": "pageBreak" }));
            }
            if let Some(items) = page.get("content").and_then(Value::as_array) {
                content.extend(items.iter().cloned());
            }
        }
    }
    let mut footnotes = Vec::new();
    let blocks = parse_blocks(&content, "content", &mut footnotes)?;
    Ok(Document {
        palette: theme::palette(root.get("theme").and_then(Value::as_str))?,
        page: page(root.get("page"))?,
        properties: properties(root.get("properties"))?,
        cover: cover(root.get("cover"))?,
        toc: toc(root.get("toc"))?,
        header: band(root.get("header"), "header")?,
        footer: band(root.get("footer"), "footer")?,
        blocks,
        footnotes,
    })
}
