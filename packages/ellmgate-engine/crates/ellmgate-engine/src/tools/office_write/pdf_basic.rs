use std::collections::BTreeSet;

use serde_json::{Value, json};

#[derive(Debug, Default)]
pub(super) struct BasicLayout {
    pub items: Vec<Value>,
    pub omitted: BTreeSet<&'static str>,
}

fn plain(runs: &Value) -> String {
    let Some(runs) = runs.as_array() else {
        return String::new();
    };
    runs.iter()
        .map(|run| {
            if run.get("br").is_some() {
                String::from(" ")
            } else if let Some(label) = run.get("fn").and_then(Value::as_str) {
                format!("[{label}]")
            } else {
                run.get("text")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string()
            }
        })
        .collect()
}

fn text_of(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

impl BasicLayout {
    fn text(&mut self, text: String, size: Option<f64>, bold: bool) {
        if text.trim().is_empty() {
            return;
        }
        let mut item = json!({ "type": "text", "text": text });
        if let Some(size) = size {
            item["fontSize"] = json!(size);
        }
        if bold {
            item["bold"] = json!(true);
        }
        self.items.push(item);
    }

    fn heading(&mut self, text: String, level: i64) {
        self.items
            .push(json!({ "type": "heading", "text": text, "level": level }));
    }

    fn list(&mut self, block: &Value, depth: usize) {
        let ordered = block
            .get("ordered")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let start = block.get("start").and_then(Value::as_u64).unwrap_or(1);
        let items = block.get("items").and_then(Value::as_array);
        for (index, item) in items.into_iter().flatten().enumerate() {
            let marker = if ordered {
                format!("{}.", start + index as u64)
            } else {
                String::from("-")
            };
            let indent = "    ".repeat(depth);
            self.text(
                format!("{indent}{marker} {}", plain(&item["runs"])),
                None,
                false,
            );
            if let Some(children) = item.get("children").and_then(Value::as_array) {
                self.blocks(children, depth + 1);
            }
        }
    }

    fn table(&mut self, block: &Value) {
        let mut rows = Vec::new();
        let has_header = block
            .get("has_header")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        if has_header {
            let header: Vec<String> = block["columns"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|column| plain(&column["header"]))
                .collect();
            rows.push(header);
        }
        for row in block["rows"].as_array().into_iter().flatten() {
            rows.push(row.as_array().into_iter().flatten().map(plain).collect());
        }
        self.items.push(json!({ "type": "table", "rows": rows }));
        if let Some(caption) = text_of(block, "caption") {
            self.text(caption, Some(9.0), false);
        }
    }

    fn block(&mut self, block: &Value, depth: usize) {
        match block.get("t").and_then(Value::as_str).unwrap_or_default() {
            "heading" => {
                let level = block.get("level").and_then(Value::as_i64).unwrap_or(1);
                self.heading(plain(&block["runs"]), level);
            }
            "para" => {
                let size = match block.get("style").and_then(Value::as_str) {
                    Some("lead") => Some(13.0),
                    Some("note" | "caption" | "small") => Some(9.0),
                    _ => None,
                };
                self.text(plain(&block["runs"]), size, false);
            }
            "list" => self.list(block, depth),
            "table" => self.table(block),
            "callout" => {
                if let Some(title) = text_of(block, "title") {
                    self.text(title, None, true);
                }
                self.text(plain(&block["runs"]), None, false);
            }
            "quote" => {
                let quote = plain(&block["runs"]);
                match text_of(block, "attribution") {
                    Some(by) => self.text(format!("\"{quote}\" - {by}"), None, false),
                    None => self.text(format!("\"{quote}\""), None, false),
                }
            }
            "code" => {
                for line in block["text"].as_str().unwrap_or_default().lines() {
                    self.text(format!("    {line}"), Some(9.0), false);
                }
            }
            "kpis" => {
                for item in block["items"].as_array().into_iter().flatten() {
                    let label = item["label"].as_str().unwrap_or_default();
                    let value = item["value"].as_str().unwrap_or_default();
                    match text_of(item, "delta") {
                        Some(delta) => self.text(format!("{label}: {value} ({delta})"), None, true),
                        None => self.text(format!("{label}: {value}"), None, true),
                    }
                }
            }
            "pagebreak" => self.items.push(json!({ "type": "pageBreak" })),
            "rule" => {}
            "toc" => {
                self.omitted.insert("the table of contents");
            }
            "image" => {
                self.omitted.insert("images");
            }
            "chart" => {
                self.omitted.insert("charts");
            }
            _ => {}
        }
    }

    fn blocks(&mut self, blocks: &[Value], depth: usize) {
        for block in blocks {
            self.block(block, depth);
        }
    }

    fn cover(&mut self, cover: &Value) {
        if let Some(title) = text_of(cover, "title") {
            self.heading(title, 1);
        }
        for key in ["subtitle", "author", "organisation", "date"] {
            if let Some(text) = text_of(cover, key) {
                self.text(text, None, false);
            }
        }
        self.items.push(json!({ "type": "pageBreak" }));
    }

    fn footnotes(&mut self, footnotes: &Value) {
        let Some(notes) = footnotes.as_object().filter(|notes| !notes.is_empty()) else {
            return;
        };
        self.heading(String::from("Notes"), 2);
        for (label, runs) in notes {
            self.text(format!("[{label}] {}", plain(runs)), Some(9.0), false);
        }
    }
}

pub(super) fn basic_layout(data: &Value) -> BasicLayout {
    let mut layout = BasicLayout::default();
    if data.get("cover").is_some_and(Value::is_object) {
        layout.cover(&data["cover"]);
    }
    if data.get("toc").is_some_and(|toc| !toc.is_null()) {
        layout.omitted.insert("the table of contents");
    }
    if ["header", "footer"]
        .iter()
        .any(|key| data.get(*key).is_some_and(|band| !band.is_null()))
    {
        layout.omitted.insert("headers and footers");
    }
    if let Some(blocks) = data.get("blocks").and_then(Value::as_array) {
        layout.blocks(blocks, 0);
    }
    layout.footnotes(&data["footnotes"]);
    layout
}

pub(super) fn basic_spec(data: &Value, layout: &BasicLayout) -> Value {
    let properties = &data["properties"];
    json!({
        "format": "pdf",
        "pages": [{ "content": layout.items }],
        "metadata": {
            "title": properties["title"],
            "author": properties["author"],
            "subject": properties["subject"],
        },
    })
}

#[cfg(test)]
#[path = "pdf_basic_tests.rs"]
mod tests;
