use std::panic::{AssertUnwindSafe, catch_unwind};

use lopdf::{Dictionary, Document, Object};

use crate::error::{OfficeError, Result, malformed};
use crate::read::ReadOptions;
use crate::read::range::numbers;
use crate::read::view::{View, plural};

const MAX_DECOMPRESSED_BYTES: usize = 64 * 1024 * 1024;
const MAX_FIELD_DEPTH: usize = 32;
const MAX_FIELDS: usize = 2_000;

pub(super) fn decode_text_string(bytes: &[u8]) -> String {
    if let Some(utf16) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        let units: Vec<u16> = utf16
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| u16::from_be_bytes(*pair))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    if let Some(utf8) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(utf8).into_owned();
    }
    bytes.iter().map(|byte| char::from(*byte)).collect()
}

fn guarded<T>(work: impl FnOnce() -> Result<T>) -> Result<T> {
    catch_unwind(AssertUnwindSafe(work))
        .unwrap_or_else(|_| Err(malformed("the PDF structure could not be parsed")))
}

fn resolve<'a>(doc: &'a Document, object: &'a Object) -> Option<&'a Object> {
    doc.dereference(object).ok().map(|(_, resolved)| resolved)
}

fn dictionary<'a>(doc: &'a Document, object: &'a Object) -> Option<&'a Dictionary> {
    resolve(doc, object)?.as_dict().ok()
}

fn text_entry(doc: &Document, dict: &Dictionary, key: &[u8]) -> Option<String> {
    let value = resolve(doc, dict.get(key).ok()?)?;
    match value {
        Object::String(bytes, _) => Some(decode_text_string(bytes)),
        Object::Name(name) => Some(String::from_utf8_lossy(name).into_owned()),
        _ => None,
    }
}

fn info_title(doc: &Document) -> Option<String> {
    let info = dictionary(doc, doc.trailer.get(b"Info").ok()?)?;
    text_entry(doc, info, b"Title").filter(|title| !title.trim().is_empty())
}

fn field_kind(kind: Option<&str>) -> &'static str {
    match kind {
        Some("Tx") => "text",
        Some("Btn") => "button",
        Some("Ch") => "choice",
        Some("Sig") => "signature",
        _ => "field",
    }
}

struct FieldWalk<'a> {
    doc: &'a Document,
    lines: Vec<String>,
}

impl FieldWalk<'_> {
    fn visit(&mut self, object: &Object, prefix: &str, inherited: Option<String>, depth: usize) {
        if depth > MAX_FIELD_DEPTH || self.lines.len() >= MAX_FIELDS {
            return;
        }
        let Some(field) = dictionary(self.doc, object) else {
            return;
        };
        let own = text_entry(self.doc, field, b"T");
        let name = match (&own, prefix.is_empty()) {
            (Some(own), true) => own.clone(),
            (Some(own), false) => format!("{prefix}.{own}"),
            (None, _) => prefix.to_string(),
        };
        let kind = text_entry(self.doc, field, b"FT").or(inherited);
        let kids: Vec<Object> = field
            .get(b"Kids")
            .ok()
            .and_then(|kids| resolve(self.doc, kids))
            .and_then(|kids| kids.as_array().ok())
            .cloned()
            .unwrap_or_default();
        let named_kids = kids
            .iter()
            .any(|kid| dictionary(self.doc, kid).is_some_and(|dict| dict.has(b"T")));
        if named_kids {
            for kid in &kids {
                self.visit(kid, &name, kind.clone(), depth + 1);
            }
            return;
        }
        let value = match field
            .get(b"V")
            .ok()
            .and_then(|value| resolve(self.doc, value))
        {
            Some(Object::String(bytes, _)) => format!("\"{}\"", decode_text_string(bytes)),
            Some(Object::Name(name)) => String::from_utf8_lossy(name).into_owned(),
            Some(Object::Array(items)) => format!("{} values", items.len()),
            _ => String::from("\"\""),
        };
        self.lines.push(format!(
            "field \"{name}\" ({}) = {value}",
            field_kind(kind.as_deref())
        ));
    }
}

fn form_fields(doc: &Document) -> Vec<String> {
    let Some(form) = doc
        .catalog()
        .ok()
        .and_then(|catalog| catalog.get(b"AcroForm").ok())
        .and_then(|form| dictionary(doc, form))
    else {
        return Vec::new();
    };
    let fields: Vec<Object> = form
        .get(b"Fields")
        .ok()
        .and_then(|fields| resolve(doc, fields))
        .and_then(|fields| fields.as_array().ok())
        .cloned()
        .unwrap_or_default();
    let mut walk = FieldWalk {
        doc,
        lines: Vec::new(),
    };
    for field in &fields {
        walk.visit(field, "", None, 0);
    }
    walk.lines
}

pub(super) fn view(bytes: &[u8], options: &ReadOptions) -> Result<String> {
    guarded(|| {
        let doc = Document::load_mem(bytes).map_err(|_| malformed("it is not a readable PDF"))?;
        if doc.is_encrypted() {
            return Err(OfficeError::Unsupported(String::from(
                "this PDF is encrypted, so its text cannot be read without the password",
            )));
        }
        let pages = doc.get_pages();
        let selected = match options.range.as_deref() {
            Some(spec) => numbers(spec, pages.len())?,
            None => (1..=pages.len()).collect(),
        };
        let fields = form_fields(&doc);
        let mut view = View::new(options.max_lines);
        for number in selected {
            let Ok(page) = u32::try_from(number) else {
                continue;
            };
            view.line(format!("page {number}"));
            let text = doc
                .extract_text_with_limit(&[page], MAX_DECOMPRESSED_BYTES)
                .unwrap_or_default();
            let lines: Vec<&str> = text
                .lines()
                .map(str::trim_end)
                .filter(|line| !line.trim().is_empty())
                .collect();
            if lines.is_empty() {
                view.line("  [no extractable text; the page may be scanned or drawn]");
            }
            for line in lines {
                view.item("", line);
            }
            if view.full() {
                break;
            }
        }
        for field in &fields {
            view.line(field.clone());
        }
        let mut summary = vec![
            String::from("PDF"),
            plural(pages.len(), "page", "pages"),
            format!("version {}", doc.version),
        ];
        if let Some(title) = info_title(&doc) {
            summary.push(format!("title \"{title}\""));
        }
        if !fields.is_empty() {
            summary.push(format!(
                "AcroForm with {}",
                plural(fields.len(), "field", "fields")
            ));
        }
        let body = view.finish("pass range, such as 4-8, or a smaller offset and limit");
        Ok(format!(
            "{}\nLocators: page N; form fields by their full name.\n{body}",
            summary.join(", ")
        ))
    })
}

#[cfg(test)]
#[path = "pdf_tests.rs"]
mod tests;
