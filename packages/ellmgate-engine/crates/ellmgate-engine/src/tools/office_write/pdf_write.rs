use super::*;

pub(super) const PDF_PAGE_W: f64 = 612.0;
pub(super) const PDF_PAGE_H: f64 = 792.0;
pub(super) const PDF_MARGIN: f64 = 50.0;
pub(super) const PDF_LINE_FACTOR: f64 = 1.4;
pub(super) const PDF_CONTENT_W: f64 = PDF_PAGE_W - 2.0 * PDF_MARGIN;

pub(super) const HELVETICA_WIDTHS: [u16; 95] = [
    278, 278, 355, 556, 556, 889, 667, 222, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
    556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667,
    611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
    667, 611, 278, 278, 278, 469, 556, 222, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500,
    222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

pub(super) const HELVETICA_BOLD_WIDTHS: [u16; 95] = [
    278, 333, 474, 556, 556, 889, 722, 278, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
    556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667,
    611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
    667, 611, 333, 278, 333, 584, 556, 278, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556,
    278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];

pub(super) fn pdf_text_width(text: &str, size: f64, bold: bool) -> f64 {
    let table = if bold {
        &HELVETICA_BOLD_WIDTHS
    } else {
        &HELVETICA_WIDTHS
    };
    let mut units: u32 = 0;
    for ch in text.chars() {
        let code = ch as u32;
        let width = if (32..=126).contains(&code) {
            table[(code - 32) as usize]
        } else {
            556
        };
        units += width as u32;
    }
    units as f64 / 1000.0 * size
}

pub(super) fn pdf_wrap_text(text: &str, size: f64, bold: bool) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    let mut current = String::new();
    for word in text.split_whitespace() {
        let candidate = if current.is_empty() {
            word.to_string()
        } else {
            format!("{current} {word}")
        };
        if pdf_text_width(&candidate, size, bold) > PDF_CONTENT_W && !current.is_empty() {
            lines.push(std::mem::take(&mut current));
            current = word.to_string();
        } else {
            current = candidate;
        }
    }
    if !current.is_empty() {
        lines.push(current);
    }
    if lines.is_empty() {
        lines.push(String::new());
    }
    lines
}

pub(super) fn pdf_truncate(text: &str, size: f64, bold: bool, max_width: f64) -> String {
    if pdf_text_width(text, size, bold) <= max_width {
        return text.to_string();
    }
    let mut chars: Vec<char> = text.chars().collect();
    while !chars.is_empty() {
        let candidate: String = chars.iter().collect();
        if pdf_text_width(&format!("{candidate}..."), size, bold) <= max_width {
            break;
        }
        chars.pop();
    }
    let head: String = chars.iter().collect();
    format!("{head}...")
}

pub(super) fn pdf_heading_size(level: i64) -> f64 {
    match level {
        2 => 20.0,
        3 => 16.0,
        4 => 14.0,
        5 => 12.0,
        6 => 11.0,
        _ => 24.0,
    }
}

pub(super) fn pdf_font_dict(base_font: &str) -> Dictionary {
    dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => base_font,
        "Encoding" => "WinAnsiEncoding",
    }
}

pub(super) fn pdf_text_run(
    font: &str,
    size: f64,
    x: f64,
    baseline: f64,
    text: &str,
) -> Vec<Operation> {
    vec![
        Operation::new("BT", vec![]),
        Operation::new("Tf", vec![font.into(), size.into()]),
        Operation::new("rg", vec![0.into(), 0.into(), 0.into()]),
        Operation::new("Td", vec![x.into(), baseline.into()]),
        Operation::new("Tj", vec![Object::string_literal(text)]),
        Operation::new("ET", vec![]),
    ]
}

pub(super) fn pdf_stroke_line(
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
    thickness: f64,
    gray: f64,
) -> Vec<Operation> {
    vec![
        Operation::new("q", vec![]),
        Operation::new("w", vec![thickness.into()]),
        Operation::new("RG", vec![gray.into(), gray.into(), gray.into()]),
        Operation::new("m", vec![x1.into(), y1.into()]),
        Operation::new("l", vec![x2.into(), y2.into()]),
        Operation::new("S", vec![]),
        Operation::new("Q", vec![]),
    ]
}

pub(super) fn pdf_fill_rect(x: f64, y: f64, w: f64, h: f64, gray: f64) -> Vec<Operation> {
    vec![
        Operation::new("q", vec![]),
        Operation::new("rg", vec![gray.into(), gray.into(), gray.into()]),
        Operation::new("re", vec![x.into(), y.into(), w.into(), h.into()]),
        Operation::new("f", vec![]),
        Operation::new("Q", vec![]),
    ]
}

pub(super) struct PdfLayout {
    pub(super) pages: Vec<Vec<Operation>>,
    pub(super) y: f64,
}

impl PdfLayout {
    pub(super) fn new() -> Self {
        Self {
            pages: vec![Vec::new()],
            y: PDF_PAGE_H - PDF_MARGIN,
        }
    }

    pub(super) fn new_page(&mut self) {
        self.pages.push(Vec::new());
        self.y = PDF_PAGE_H - PDF_MARGIN;
    }

    pub(super) fn ensure_space(&mut self, needed: f64) {
        if self.y - needed < PDF_MARGIN {
            self.new_page();
        }
    }

    pub(super) fn push_ops(&mut self, mut operations: Vec<Operation>) {
        match self.pages.last_mut() {
            Some(page) => page.append(&mut operations),
            None => self.pages.push(operations),
        }
    }

    pub(super) fn draw_text(&mut self, text: &str, size: f64, bold: bool) {
        let font = if bold { "F2" } else { "F1" };
        let line_height = size * PDF_LINE_FACTOR;
        for line in pdf_wrap_text(text, size, bold) {
            self.ensure_space(line_height);
            let baseline = self.y - size;
            self.push_ops(pdf_text_run(font, size, PDF_MARGIN, baseline, &line));
            self.y -= line_height;
        }
    }

    pub(super) fn draw_table(&mut self, rows: &[Vec<String>]) {
        if rows.is_empty() {
            return;
        }
        let font_size = 9.0;
        let cell_padding = 4.0;
        let row_height = font_size * PDF_LINE_FACTOR + 2.0 * cell_padding;
        let col_count = rows.iter().map(Vec::len).max().unwrap_or(0);
        if col_count == 0 {
            return;
        }
        let col_width = PDF_CONTENT_W / col_count as f64;

        for (index, row) in rows.iter().enumerate() {
            self.ensure_space(row_height);
            let row_y = self.y - row_height;
            let top = self.y;

            if index == 0 {
                self.push_ops(pdf_fill_rect(
                    PDF_MARGIN,
                    row_y,
                    PDF_CONTENT_W,
                    row_height,
                    0.9,
                ));
            }

            for column in 0..=col_count {
                let x = PDF_MARGIN + column as f64 * col_width;
                self.push_ops(pdf_stroke_line(x, top, x, row_y, 0.5, 0.6));
            }
            self.push_ops(pdf_stroke_line(
                PDF_MARGIN,
                top,
                PDF_MARGIN + PDF_CONTENT_W,
                top,
                0.5,
                0.6,
            ));

            let bold = index == 0;
            let font = if bold { "F2" } else { "F1" };
            for (column, cell) in row.iter().enumerate() {
                let max_width = col_width - 2.0 * cell_padding;
                let truncated = pdf_truncate(cell, font_size, bold, max_width);
                let tx = PDF_MARGIN + column as f64 * col_width + cell_padding;
                let ty = row_y + cell_padding;
                self.push_ops(pdf_text_run(font, font_size, tx, ty, &truncated));
            }

            self.y = row_y;
        }

        self.push_ops(pdf_stroke_line(
            PDF_MARGIN,
            self.y,
            PDF_MARGIN + PDF_CONTENT_W,
            self.y,
            0.5,
            0.6,
        ));
        self.y -= 10.0;
    }

    pub(super) fn render_item(&mut self, item: &Value) {
        match item.get("type").and_then(Value::as_str) {
            Some("heading") => {
                let level = item.get("level").and_then(Value::as_i64).unwrap_or(1);
                let size = pdf_heading_size(level);
                let text = item.get("text").and_then(Value::as_str).unwrap_or("");
                self.y -= 8.0;
                self.draw_text(text, size, true);
                self.y -= 4.0;
            }
            Some("text") => {
                let text = item.get("text").and_then(Value::as_str).unwrap_or("");
                let size = item.get("fontSize").and_then(Value::as_f64).unwrap_or(11.0);
                let bold = item.get("bold").and_then(Value::as_bool).unwrap_or(false);
                self.draw_text(text, size, bold);
                self.y -= 4.0;
            }
            Some("table") => {
                let rows = rows_of(item.get("rows").unwrap_or(&Value::Null));
                self.draw_table(&rows);
            }
            Some("pageBreak") => {
                self.new_page();
            }
            _ => {}
        }
    }
}

pub(super) fn write_pdf(path: &std::path::Path, spec: &Value) -> anyhow::Result<()> {
    let pages = spec
        .get("pages")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut layout = PdfLayout::new();
    for page in &pages {
        if let Some(content) = page.get("content").and_then(Value::as_array) {
            for item in content {
                layout.render_item(item);
            }
        }
    }

    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let helvetica_id = doc.add_object(pdf_font_dict("Helvetica"));
    let helvetica_bold_id = doc.add_object(pdf_font_dict("Helvetica-Bold"));
    let resources_id = doc.add_object(dictionary! {
        "Font" => dictionary! {
            "F1" => helvetica_id,
            "F2" => helvetica_bold_id,
        },
    });

    let mut kids: Vec<Object> = Vec::new();
    for operations in layout.pages {
        let content = Content { operations };
        let content_id = doc.add_object(Stream::new(Dictionary::new(), content.encode()?));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "Contents" => content_id,
            "Resources" => resources_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
        });
        kids.push(Object::Reference(page_id));
    }

    let count = kids.len() as i64;
    let pages_dictionary = dictionary! {
        "Type" => "Pages",
        "Kids" => kids,
        "Count" => count,
    };
    doc.objects
        .insert(pages_id, Object::Dictionary(pages_dictionary));

    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
    });
    doc.trailer.set("Root", catalog_id);

    if let Some(metadata) = spec.get("metadata") {
        let mut info = Dictionary::new();
        let mut has_any = false;
        for (key, name) in [
            ("title", "Title"),
            ("author", "Author"),
            ("subject", "Subject"),
        ] {
            if let Some(value) = metadata.get(key).and_then(Value::as_str) {
                info.set(name, Object::string_literal(value));
                has_any = true;
            }
        }
        if has_any {
            let info_id = doc.add_object(info);
            doc.trailer.set("Info", info_id);
        }
    }

    let mut buffer = Vec::new();
    doc.save_to(&mut buffer)?;
    write_file(path, &buffer)
}
