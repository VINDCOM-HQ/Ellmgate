use std::collections::HashMap;

use serde_json::{Map, Value, json};

use crate::assets::{Assets, probe};
use crate::chart::{Chart, ChartKind, Legend};
use crate::error::Result;
use crate::flow::{
    Align, Band, Block, Document, ListItem, ParaStyle, Run, TableLook, Tone, Width, parse_document,
};
use crate::write::Finding;
use crate::write::theme::Palette;

#[derive(Debug, Clone)]
pub struct RenderInput {
    pub data: Value,
    pub images: Vec<(String, Vec<u8>)>,
    pub findings: Vec<Finding>,
}

fn hex(colour: u32) -> String {
    format!("#{colour:06X}")
}

fn safe_link(link: &str) -> Option<&str> {
    let lower = link.trim().to_ascii_lowercase();
    (lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:"))
        .then_some(link.trim())
}

fn run(run: &Run) -> Value {
    let mut out = Map::new();
    if run.line_break {
        out.insert(String::from("br"), json!(true));
        return Value::Object(out);
    }
    if let Some(label) = &run.footnote {
        out.insert(String::from("fn"), json!(label));
        return Value::Object(out);
    }
    out.insert(String::from("text"), json!(run.text));
    for (key, on) in [
        ("b", run.bold),
        ("i", run.italic),
        ("code", run.code),
        ("s", run.strike),
        ("sup", run.superscript),
        ("sub", run.subscript),
    ] {
        if on {
            out.insert(key.to_string(), json!(true));
        }
    }
    if let Some(link) = run.link.as_deref().and_then(safe_link) {
        out.insert(String::from("link"), json!(link));
    }
    Value::Object(out)
}

fn runs(list: &[Run]) -> Value {
    Value::Array(list.iter().map(run).collect())
}

fn align(value: Option<Align>) -> Value {
    match value {
        Some(Align::Centre) => json!("centre"),
        Some(Align::Right) => json!("right"),
        Some(Align::Justify) => json!("justify"),
        Some(Align::Left) => json!("left"),
        None => Value::Null,
    }
}

fn width(value: Option<Width>) -> (Value, Value) {
    match value {
        Some(Width::Percent(percent)) => (json!(percent), Value::Null),
        Some(Width::Millimetres(millimetres)) => (Value::Null, json!(millimetres)),
        None => (Value::Null, Value::Null),
    }
}

pub(crate) fn chart(chart: &Chart, palette: &Palette) -> Value {
    let kind = match chart.kind {
        ChartKind::Column => "column",
        ChartKind::Bar => "bar",
        ChartKind::Line => "line",
        ChartKind::Area => "area",
        ChartKind::Pie => "pie",
        ChartKind::Doughnut => "doughnut",
        ChartKind::Scatter => "scatter",
        ChartKind::StackedColumn => "stackedColumn",
        ChartKind::StackedBar => "stackedBar",
        ChartKind::StackedArea => "stackedArea",
        ChartKind::PercentColumn => "percentColumn",
    };
    let series: Vec<Value> = chart
        .series
        .iter()
        .enumerate()
        .map(|(index, series)| {
            json!({
                "name": series.name,
                "values": series.values.iter().map(|value| if value.is_finite() { json!(value) } else { Value::Null }).collect::<Vec<_>>(),
                "colour": hex(series.colour.unwrap_or(palette.series[index % palette.series.len()])),
            })
        })
        .collect();
    json!({
        "kind": kind,
        "title": chart.title,
        "categories": chart.categories,
        "series": series,
        "palette": palette.series.iter().map(|colour| hex(*colour)).collect::<Vec<_>>(),
        "x_axis": chart.x_axis,
        "y_axis": chart.y_axis,
        "legend": chart.shows_legend() && chart.legend != Legend::None,
        "labels": chart.data_labels,
        "number_format": chart.number_format,
    })
}

struct Builder<'a> {
    assets: &'a dyn Assets,
    palette: Palette,
    images: Vec<(String, Vec<u8>)>,
    by_path: HashMap<String, String>,
    findings: Vec<Finding>,
}

impl Builder<'_> {
    fn image(&mut self, path: &str) -> Result<String> {
        if let Some(id) = self.by_path.get(path) {
            return Ok(id.clone());
        }
        let image = probe(self.assets.load(path)?, path)?;
        let id = format!("img{}.{}", self.images.len() + 1, image.kind.extension());
        self.images.push((id.clone(), image.bytes));
        self.by_path.insert(path.to_string(), id.clone());
        Ok(id)
    }

    fn items(&mut self, items: &[ListItem]) -> Result<Value> {
        let mut out = Vec::new();
        for item in items {
            let mut item_runs = item.runs.clone();
            if let Some(done) = item.checked {
                item_runs.insert(0, Run::plain(if done { "\u{2612} " } else { "\u{2610} " }));
            }
            out.push(json!({ "runs": runs(&item_runs), "children": self.blocks(&item.children)? }));
        }
        Ok(Value::Array(out))
    }

    fn blocks(&mut self, blocks: &[Block]) -> Result<Value> {
        let mut out = Vec::new();
        for block in blocks {
            out.push(match block {
                Block::Heading { level, runs: content } => json!({ "t": "heading", "level": level, "runs": runs(content) }),
                Block::Paragraph { runs: content, style, align: alignment } => {
                    let style = match style {
                        ParaStyle::Normal => "normal",
                        ParaStyle::Lead => "lead",
                        ParaStyle::Note => "note",
                        ParaStyle::Caption => "caption",
                        ParaStyle::Small => "small",
                    };
                    json!({ "t": "para", "style": style, "align": align(*alignment), "runs": runs(content) })
                }
                Block::List { ordered, start, items } => json!({ "t": "list", "ordered": ordered, "start": start, "items": self.items(items)? }),
                Block::Table { columns, has_header, rows, caption, look } => {
                    let look = match look {
                        TableLook::Striped => "striped",
                        TableLook::Grid => "grid",
                        TableLook::Minimal => "minimal",
                    };
                    json!({
                        "t": "table",
                        "columns": columns.iter().map(|column| json!({ "header": runs(&column.header), "align": align(column.align), "width": column.width })).collect::<Vec<_>>(),
                        "has_header": has_header,
                        "rows": rows.iter().map(|row| row.iter().map(|cell| runs(cell)).collect::<Vec<_>>()).collect::<Vec<_>>(),
                        "caption": caption,
                        "look": look,
                    })
                }
                Block::Image { path, alt, width: size, caption, align: alignment } => {
                    if alt.trim().is_empty() {
                        self.findings.push(Finding::new(path, "has no alt text; add alt so screen readers can describe it"));
                    }
                    let id = self.image(path)?;
                    let (percent, millimetres) = width(*size);
                    json!({ "t": "image", "id": id, "alt": alt, "width_pct": percent, "width_mm": millimetres, "caption": caption, "align": align(Some(*alignment)) })
                }
                Block::Chart { chart: model, caption, width: size } => {
                    let (percent, millimetres) = width(*size);
                    json!({ "t": "chart", "chart": chart(model, &self.palette), "caption": caption, "width_pct": percent, "width_mm": millimetres })
                }
                Block::Callout { tone, title, runs: content } => {
                    let tone = match tone {
                        Tone::Info => "info",
                        Tone::Warning => "warning",
                        Tone::Success => "success",
                        Tone::Note => "note",
                    };
                    json!({ "t": "callout", "tone": tone, "title": title, "runs": runs(content) })
                }
                Block::Quote { runs: content, attribution } => json!({ "t": "quote", "runs": runs(content), "attribution": attribution }),
                Block::Code { text, language } => json!({ "t": "code", "text": text, "language": language }),
                Block::Kpis { items } => json!({ "t": "kpis", "items": items.iter().map(|item| json!({ "label": item.label, "value": item.value, "delta": item.delta })).collect::<Vec<_>>() }),
                Block::PageBreak => json!({ "t": "pagebreak" }),
                Block::Rule => json!({ "t": "rule" }),
                Block::Toc => json!({ "t": "toc" }),
            });
        }
        Ok(Value::Array(out))
    }
}

fn band_parts(text: &str, title: &str) -> Value {
    let mut parts = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find('{') {
        let (before, after) = rest.split_at(start);
        if !before.is_empty() {
            parts.push(json!({ "t": "text", "v": before }));
        }
        let Some(end) = after.find('}') else {
            break;
        };
        match &after[1..end] {
            "page" => parts.push(json!({ "t": "page" })),
            "pages" => parts.push(json!({ "t": "pages" })),
            "title" => parts.push(json!({ "t": "text", "v": title })),
            other => parts.push(json!({ "t": "text", "v": format!("{{{other}}}") })),
        }
        rest = &after[end + 1..];
    }
    if !rest.is_empty() {
        parts.push(json!({ "t": "text", "v": rest }));
    }
    Value::Array(parts)
}

fn band(value: Option<&Band>, title: &str) -> Value {
    value.map_or(Value::Null, |band| {
        json!({ "left": band_parts(&band.left, title), "centre": band_parts(&band.centre, title), "right": band_parts(&band.right, title) })
    })
}

pub(crate) fn theme(palette: &Palette) -> Value {
    json!({
        "name": palette.name,
        "primary": hex(palette.primary),
        "accent": hex(palette.accent),
        "light": hex(palette.light),
        "text": hex(palette.text),
        "muted": hex(palette.muted),
        "series": palette.series.iter().map(|colour| hex(*colour)).collect::<Vec<_>>(),
        "heading_font": palette.heading_font,
        "body_font": palette.body_font,
    })
}

pub(crate) fn document_input(document: &Document, assets: &dyn Assets) -> Result<RenderInput> {
    let mut builder = Builder {
        assets,
        palette: document.palette,
        images: Vec::new(),
        by_path: HashMap::new(),
        findings: Vec::new(),
    };
    let blocks = builder.blocks(&document.blocks)?;
    let title = document
        .properties
        .title
        .clone()
        .or_else(|| document.cover.as_ref().map(|cover| cover.title.clone()))
        .unwrap_or_default();
    let footnotes: Map<String, Value> = document
        .footnotes
        .iter()
        .map(|(label, content)| (label.clone(), runs(content)))
        .collect();
    let page = &document.page;
    let data = json!({
        "kind": "flow",
        "theme": theme(&document.palette),
        "page": { "width_mm": page.width_mm(), "height_mm": page.height_mm(), "margins_mm": page.margins_mm },
        "properties": { "title": title, "author": document.properties.author, "subject": document.properties.subject, "keywords": document.properties.keywords },
        "cover": document.cover.as_ref().map(|cover| json!({ "title": cover.title, "subtitle": cover.subtitle, "author": cover.author, "organisation": cover.organisation, "date": cover.date })),
        "toc": document.toc.map(|toc| toc.depth),
        "header": band(document.header.as_ref(), &title),
        "footer": band(document.footer.as_ref(), &title),
        "blocks": blocks,
        "footnotes": footnotes,
    });
    Ok(RenderInput {
        data,
        images: builder.images,
        findings: builder.findings,
    })
}

pub fn render_input(spec: &Value, assets: &dyn Assets) -> Result<RenderInput> {
    document_input(&parse_document(spec)?, assets)
}

#[cfg(test)]
#[path = "render_tests.rs"]
mod tests;
