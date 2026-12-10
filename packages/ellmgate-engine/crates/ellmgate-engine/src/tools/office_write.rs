use std::io::{Cursor, Write};

use lopdf::content::{Content, Operation};
use lopdf::{Dictionary, Document, Object, ObjectId, Stream, dictionary};
use regex::Regex;
use serde_json::Value;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use ellmgate_engine_api::tool_metadata::OfficeWriteMetadata;

use super::{ToolContext, ToolResult, relative_to, resolve_path};

pub const DESCRIPTION: &str = include_str!("../../assets/tools/office-write.txt");

fn escape_xml(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn unescape_xml(value: &str) -> String {
    value
        .replace("&apos;", "'")
        .replace("&quot;", "\"")
        .replace("&gt;", ">")
        .replace("&lt;", "<")
        .replace("&amp;", "&")
}

fn cell_string(value: &Value) -> String {
    value.as_str().map(str::to_string).unwrap_or_default()
}

fn string_array(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| items.iter().map(cell_string).collect())
        .unwrap_or_default()
}

fn rows_of(value: &Value) -> Vec<Vec<String>> {
    value
        .as_array()
        .map(|rows| {
            rows.iter()
                .map(|row| {
                    row.as_array()
                        .map(|cells| cells.iter().map(cell_string).collect())
                        .unwrap_or_default()
                })
                .collect()
        })
        .unwrap_or_default()
}

fn replace_first(haystack: &str, needle: &str, replacement: &str) -> String {
    match haystack.find(needle) {
        Some(pos) => format!(
            "{}{}{}",
            &haystack[..pos],
            replacement,
            &haystack[pos + needle.len()..]
        ),
        None => haystack.to_string(),
    }
}

fn max_captured_number(text: &str, pattern: &Regex, default: i64) -> i64 {
    let mut best: Option<i64> = None;
    for caps in pattern.captures_iter(text) {
        if let Some(group) = caps.get(1)
            && let Ok(number) = group.as_str().parse::<i64>()
        {
            best = Some(best.map_or(number, |current| current.max(number)));
        }
    }
    best.unwrap_or(default)
}

fn replace_text_in_tags(xml: &str, pattern: &Regex, find: &str, replace: &str) -> String {
    let escaped_find = escape_xml(find);
    let escaped_replace = escape_xml(replace);
    pattern
        .replace_all(xml, |caps: &regex::Captures| {
            let full = caps.get(0).map(|m| m.as_str()).unwrap_or("");
            let open = caps.get(1).map(|m| m.as_str()).unwrap_or("");
            let text = caps.get(2).map(|m| m.as_str()).unwrap_or("");
            let close = caps.get(3).map(|m| m.as_str()).unwrap_or("");
            if text.contains(&escaped_find) {
                format!(
                    "{open}{}{close}",
                    text.replace(&escaped_find, &escaped_replace)
                )
            } else {
                full.to_string()
            }
        })
        .into_owned()
}

type ZipEntries = Vec<(String, Vec<u8>)>;

fn entry_get<'a>(entries: &'a ZipEntries, name: &str) -> Option<&'a [u8]> {
    entries
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.as_slice())
}

fn entry_string(entries: &ZipEntries, name: &str) -> Option<String> {
    entry_get(entries, name).map(|data| String::from_utf8_lossy(data).into_owned())
}

fn entry_set(entries: &mut ZipEntries, name: &str, content: Vec<u8>) {
    if let Some(slot) = entries.iter_mut().find(|(key, _)| key == name) {
        slot.1 = content;
    } else {
        entries.push((name.to_string(), content));
    }
}

fn read_zip_entries(data: &[u8]) -> anyhow::Result<ZipEntries> {
    ellmgate_office::package::Package::open_with(data, &ellmgate_office::package::Limits::default())
        .map(ellmgate_office::package::Package::into_parts)
        .map_err(|error| anyhow::anyhow!("{error}"))
}

const MIB: u64 = 1024 * 1024;

fn read_capped(path: &std::path::Path, max_bytes: u64) -> anyhow::Result<Vec<u8>> {
    let too_large = |size: u64| {
        anyhow::anyhow!(
            "{} is {} MiB; Office and PDF files over {} MiB are not edited.",
            path.display(),
            size / MIB,
            max_bytes / MIB
        )
    };
    let size = std::fs::metadata(path)?.len();
    if size > max_bytes {
        return Err(too_large(size));
    }
    let bytes = crate::tools::path_guard::read_file(path)?;
    let read = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
    if read > max_bytes {
        return Err(too_large(read));
    }
    Ok(bytes)
}

fn read_office_input(path: &std::path::Path) -> anyhow::Result<Vec<u8>> {
    read_capped(path, super::read::MAX_OFFICE_BYTES)
}

fn write_zip_entries(entries: &ZipEntries) -> anyhow::Result<Vec<u8>> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, content) in entries {
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        writer.start_file(name.as_str(), options)?;
        writer.write_all(content)?;
    }
    Ok(writer.finish()?.into_inner())
}

fn write_file(path: &std::path::Path, bytes: &[u8]) -> anyhow::Result<()> {
    crate::tools::path_guard::create_parent_dirs(path)?;
    crate::tools::path_guard::write_file(path, bytes)?;
    Ok(())
}

mod xlsx;
use xlsx::*;

mod pptx_shapes;
use pptx_shapes::*;

mod pptx;
use pptx::*;

mod pdf_write;
use pdf_write::*;

mod pdf_edit;
pub use pdf_edit::*;

mod pdf_basic;

const MAX_FINDINGS_SHOWN: usize = 40;

fn library_result(written: &ellmgate_office::Written, display: &str) -> String {
    let mut output = format!("Wrote {display}: {}.", written.summary);
    if written.findings.is_empty() {
        output.push_str(
            "
Checks: no findings.",
        );
        return output;
    }
    output.push_str(
        "
Checks (fix these and write the file again):",
    );
    for finding in written.findings.iter().take(MAX_FINDINGS_SHOWN) {
        output.push_str(&format!(
            "
- {finding}"
        ));
    }
    let hidden = written.findings.len().saturating_sub(MAX_FINDINGS_SHOWN);
    if hidden > 0 {
        output.push_str(&format!(
            "
- and {hidden} more of the same kinds"
        ));
    }
    output
}

const MAX_ASSET_BYTES: u64 = 50 * 1024 * 1024;

pub(crate) struct EngineAssets<'a> {
    cwd: &'a str,
}

pub(crate) fn workspace_assets(cwd: &str) -> EngineAssets<'_> {
    EngineAssets { cwd }
}

impl ellmgate_office::Assets for EngineAssets<'_> {
    fn load(&self, reference: &str) -> ellmgate_office::Result<Vec<u8>> {
        let refuse = |detail: String| {
            ellmgate_office::OfficeError::Invalid(format!("{reference}: {detail}"))
        };
        let lower = reference.trim().to_ascii_lowercase();
        if lower.contains("://") || lower.starts_with("data:") {
            return Err(refuse(String::from(
                "images must be files in the workspace; web addresses are not fetched",
            )));
        }
        let path = crate::tools::path_guard::resolve_from(self.cwd, reference).map_err(refuse)?;
        let meta = std::fs::metadata(&path).map_err(|_| refuse(String::from("no such file")))?;
        if !meta.is_file() {
            return Err(refuse(String::from("is not a file")));
        }
        if meta.len() > MAX_ASSET_BYTES {
            return Err(refuse(String::from("is larger than 50 MiB")));
        }
        crate::tools::path_guard::read_file(&path).map_err(|error| refuse(error.to_string()))
    }
}

fn create_with_library(
    path: &std::path::Path,
    format: ellmgate_office::Format,
    spec: &Value,
    display: &str,
    cwd: &str,
) -> anyhow::Result<String> {
    let assets = EngineAssets { cwd };
    let written = ellmgate_office::create(format, spec, &assets)
        .map_err(|error| anyhow::anyhow!("{error}"))?;
    write_file(path, &written.bytes)?;
    Ok(library_result(&written, display))
}

fn is_basic_pdf_spec(spec: &Value) -> bool {
    spec.get("pages").is_some() && spec.get("content").is_none() && spec.get("paragraphs").is_none()
}

fn create_pdf(
    path: &std::path::Path,
    spec: &Value,
    display: &str,
    cwd: &str,
) -> anyhow::Result<String> {
    let assets = EngineAssets { cwd };
    if is_basic_pdf_spec(spec) {
        write_pdf(path, spec)?;
        stamp_file(path, true)?;
        return Ok(format!("Wrote {display} with the basic PDF writer."));
    }
    if let Some(rendered) = crate::office_render_seam::hooks().pdf_from_flow(spec, &assets) {
        let written = rendered.map_err(|error| anyhow::anyhow!("{error}"))?;
        write_file(path, &written.bytes)?;
        return Ok(library_result(&written, display));
    }
    let input =
        ellmgate_office::render_input(spec, &assets).map_err(|error| anyhow::anyhow!("{error}"))?;
    let layout = pdf_basic::basic_layout(&input.data);
    write_pdf(path, &pdf_basic::basic_spec(&input.data, &layout))?;
    stamp_file(path, true)?;
    Ok(basic_pdf_result(display, &layout, &input.findings))
}

fn basic_pdf_result(
    display: &str,
    layout: &pdf_basic::BasicLayout,
    findings: &[ellmgate_office::Finding],
) -> String {
    let mut output =
        format!("Wrote {display} with the basic PDF writer: text, headings, lists and tables.");
    if !layout.omitted.is_empty() {
        let omitted: Vec<&str> = layout.omitted.iter().copied().collect();
        output.push_str(&format!(
            "
Left out: {}. They {}; write a .docx to keep them.",
            omitted.join(", "),
            crate::office_render_seam::ENTERPRISE_RENDER_REQUIRED
        ));
    }
    for finding in findings.iter().take(MAX_FINDINGS_SHOWN) {
        output.push_str(&format!(
            "
- {finding}"
        ));
    }
    output
}

fn stamp_file(path: &std::path::Path, pdf: bool) -> anyhow::Result<()> {
    let bytes = crate::tools::path_guard::read_file(path)?;
    let stamped = if pdf {
        ellmgate_office::provenance::stamp_pdf(&bytes)
    } else {
        ellmgate_office::provenance::stamp(&bytes)
    }
    .map_err(|error| anyhow::anyhow!("{error}"))?;
    write_file(path, &stamped)
}

fn extension_with_dot(path: &std::path::Path) -> String {
    path.extension()
        .map(|ext| format!(".{}", ext.to_string_lossy().to_lowercase()))
        .unwrap_or_default()
}

pub fn execute(args: &Value, ctx: &ToolContext) -> anyhow::Result<ToolResult> {
    let file_path = args
        .get("filePath")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow::anyhow!("filePath is required"))?;
    let spec = args
        .get("spec")
        .ok_or_else(|| anyhow::anyhow!("spec is required"))?;
    let format = spec
        .get("format")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow::anyhow!("spec.format is required"))?;

    let path = resolve_path(&ctx.cwd, file_path);
    let filepath_display = path.to_string_lossy().replace('\\', "/");
    let extension = extension_with_dot(&path);

    match format {
        "docx" if extension != ".docx" => {
            return Err(anyhow::anyhow!(
                "File extension \"{extension}\" does not match format \"docx\". Use a .docx extension."
            ));
        }
        "xlsx" if extension != ".xlsx" => {
            return Err(anyhow::anyhow!(
                "File extension \"{extension}\" does not match format \"xlsx\". Use a .xlsx extension."
            ));
        }
        "pptx" if extension != ".pptx" => {
            return Err(anyhow::anyhow!(
                "File extension \"{extension}\" does not match format \"pptx\". Use a .pptx extension."
            ));
        }
        "pdf" if extension != ".pdf" => {
            return Err(anyhow::anyhow!(
                "File extension \"{extension}\" does not match format \"pdf\". Use a .pdf extension."
            ));
        }
        _ => {}
    }

    let exists = path.exists();
    let is_edit = spec.get("mode").and_then(Value::as_str) == Some("edit");

    let require_existing = || -> anyhow::Result<()> {
        if !exists {
            return Err(anyhow::anyhow!(
                "Cannot edit \"{filepath_display}\": file does not exist. Use create mode to generate a new file."
            ));
        }
        Ok(())
    };

    match (format, is_edit) {
        ("docx", true) => {
            require_existing()?;
            let original = read_office_input(&path)?;
            let assets = EngineAssets { cwd: &ctx.cwd };
            let written =
                ellmgate_office::edit(ellmgate_office::Format::Docx, &original, spec, &assets)
                    .map_err(|error| anyhow::anyhow!("{error}"))?;
            write_file(&path, &written.bytes)?;
            return Ok(ToolResult {
                title: relative_to(&ctx.worktree, &path),
                output: library_result(&written, &relative_to(&ctx.worktree, &path)),
                metadata: Some(super::ToolMetadata::OfficeWrite(OfficeWriteMetadata {
                    file_path: filepath_display.clone(),
                    existed: exists,
                })),
            });
        }
        ("xlsx", true) => {
            require_existing()?;
            edit_xlsx(&path, spec)?;
            stamp_file(&path, false)?;
        }
        ("xlsx", false) | ("docx", false) | ("pptx", false) => {
            let library_format = match format {
                "xlsx" => ellmgate_office::Format::Xlsx,
                "docx" => ellmgate_office::Format::Docx,
                _ => ellmgate_office::Format::Pptx,
            };
            let output = create_with_library(
                &path,
                library_format,
                spec,
                &relative_to(&ctx.worktree, &path),
                &ctx.cwd,
            )?;
            return Ok(ToolResult {
                title: relative_to(&ctx.worktree, &path),
                output,
                metadata: Some(super::ToolMetadata::OfficeWrite(OfficeWriteMetadata {
                    file_path: filepath_display.clone(),
                    existed: exists,
                })),
            });
        }
        ("pptx", true) => {
            require_existing()?;
            edit_pptx(&path, spec)?;
            stamp_file(&path, false)?;
        }
        ("pdf", true) => {
            require_existing()?;
            let output_files = edit_pdf(&path, spec)?;
            for output in &output_files {
                let written = resolve_path(&ctx.cwd, output);
                if written.exists() {
                    stamp_file(&written, true)?;
                }
            }
            return Ok(ToolResult {
                title: relative_to(&ctx.worktree, &path),
                output: format!(
                    "PDF edited successfully. Output files: {}",
                    output_files.join(", ")
                ),
                metadata: Some(super::ToolMetadata::OfficeWrite(OfficeWriteMetadata {
                    file_path: filepath_display.clone(),
                    existed: exists,
                })),
            });
        }
        ("pdf", false) => {
            let output = create_pdf(&path, spec, &relative_to(&ctx.worktree, &path), &ctx.cwd)?;
            return Ok(ToolResult {
                title: relative_to(&ctx.worktree, &path),
                output,
                metadata: Some(super::ToolMetadata::OfficeWrite(OfficeWriteMetadata {
                    file_path: filepath_display.clone(),
                    existed: exists,
                })),
            });
        }
        (other, _) => {
            return Err(anyhow::anyhow!("Unsupported office format: {other}"));
        }
    }

    Ok(ToolResult {
        title: relative_to(&ctx.worktree, &path),
        output: format!("Office document written successfully: {filepath_display}"),
        metadata: Some(super::ToolMetadata::OfficeWrite(OfficeWriteMetadata {
            file_path: filepath_display.clone(),
            existed: exists,
        })),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ctx_for(dir: &std::path::Path) -> ToolContext {
        ToolContext {
            session_id: String::new(),
            message_id: String::new(),
            worktree: dir.to_string_lossy().to_string(),
            cwd: dir.to_string_lossy().to_string(),
            directory: dir.to_string_lossy().to_string(),
        }
    }

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let mut dir = std::env::temp_dir();
        dir.push(format!("ellmgate-engine-office-{name}"));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn entry_names(bytes: &[u8]) -> Vec<String> {
        read_zip_entries(bytes)
            .unwrap()
            .into_iter()
            .map(|(name, _)| name)
            .collect()
    }

    fn entry_text(bytes: &[u8], name: &str) -> String {
        let entries = read_zip_entries(bytes).unwrap();
        entries
            .into_iter()
            .find(|(key, _)| key == name)
            .map(|(_, data)| String::from_utf8_lossy(&data).into_owned())
            .unwrap()
    }

    #[test]
    fn writes_valid_docx_zip() {
        let dir = temp_dir("docx");
        let target = dir.join("out.docx");
        let ctx = ctx_for(&dir);
        let args = json!({
            "filePath": target.to_string_lossy(),
            "spec": {
                "format": "docx",
                "paragraphs": [
                    { "type": "heading", "level": 1, "text": "Title" },
                    { "type": "paragraph", "text": "Hello <World> & \"friends\"" },
                    { "type": "table", "rows": [["a", "b"], ["c", "d"]] }
                ]
            }
        });
        let result = execute(&args, &ctx).unwrap();
        assert_eq!(result.metadata_json().get("existed"), Some(&json!(false)));
        let bytes = std::fs::read(&target).unwrap();
        let names = entry_names(&bytes);
        assert!(names.contains(&String::from("[Content_Types].xml")));
        assert!(names.contains(&String::from("word/document.xml")));
        assert!(names.contains(&String::from("word/styles.xml")));
        let document = entry_text(&bytes, "word/document.xml");
        assert!(document.contains(r#"<w:pStyle w:val="Heading1"/>"#));
        assert!(document.contains("Title"));
        assert!(document.contains("Hello &lt;World&gt; &amp; &quot;friends&quot;"));
        assert!(document.contains("<w:tbl>"));
    }

    #[test]
    fn writes_valid_xlsx_zip() {
        let dir = temp_dir("xlsx");
        let target = dir.join("out.xlsx");
        let ctx = ctx_for(&dir);
        let args = json!({
            "filePath": target.to_string_lossy(),
            "spec": {
                "format": "xlsx",
                "sheets": [
                    { "name": "People", "data": [["Name", "Age"], ["Alice", 30], ["Bob", true]] }
                ]
            }
        });
        let result = execute(&args, &ctx).unwrap();
        assert!(
            result.output.contains("1 sheet: People (A1:B3)"),
            "{}",
            result.output
        );
        assert!(
            result.output.contains("Checks: no findings."),
            "{}",
            result.output
        );
        let bytes = std::fs::read(&target).unwrap();
        let names = entry_names(&bytes);
        assert!(names.contains(&String::from("xl/workbook.xml")));
        assert!(names.contains(&String::from("xl/worksheets/sheet1.xml")));
        let view = ellmgate_office::read_view(
            ellmgate_office::Format::Xlsx,
            &bytes,
            &ellmgate_office::ReadOptions::default(),
        )
        .unwrap();
        assert!(view.contains("row 2  A2 \"Alice\" | B2 30"), "{view}");
        assert!(view.contains("B3 TRUE"), "{view}");
    }

    #[test]
    fn xlsx_formula_errors_and_unsafe_formulas_are_reported() {
        let dir = temp_dir("xlsx-checks");
        let target = dir.join("model.xlsx");
        let ctx = ctx_for(&dir);
        let checked = json!({
            "filePath": target.to_string_lossy(),
            "spec": { "format": "xlsx", "sheets": [
                { "name": "Calc", "rows": [["Value", 4], ["Ratio", "=B1/0"], ["Total", "=B1*2"]] }
            ] }
        });
        let result = execute(&checked, &ctx).unwrap();
        assert!(
            result.output.contains("2 formulas (all evaluated)"),
            "{}",
            result.output
        );
        assert!(
            result.output.contains("- Calc!B2: gives #DIV/0!"),
            "{}",
            result.output
        );

        let unsafe_formula = json!({
            "filePath": dir.join("bad.xlsx").to_string_lossy(),
            "spec": { "format": "xlsx", "sheets": [
                { "name": "S", "rows": [["x", "=WEBSERVICE(\"https://example.com\")"]] }
            ] }
        });
        let error = execute(&unsafe_formula, &ctx).unwrap_err().to_string();
        assert!(
            error.contains("S!B1") && error.contains("WEBSERVICE"),
            "{error}"
        );
        assert!(!dir.join("bad.xlsx").exists());
    }

    #[test]
    fn word_documents_are_written_through_the_library_with_project_images() {
        let dir = temp_dir("docx-library");
        let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13];
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&64u32.to_be_bytes());
        png.extend_from_slice(&32u32.to_be_bytes());
        png.extend_from_slice(&[8, 6, 0, 0, 0, 0, 0, 0, 0]);
        std::fs::write(dir.join("logo.png"), &png).unwrap();
        let target = dir.join("report.docx");
        let ctx = ctx_for(&dir);
        let args = json!({
            "filePath": target.to_string_lossy(),
            "spec": { "format": "docx", "content": [
                "# Summary\n\nExposure fell **4%**.",
                { "type": "image", "path": "logo.png", "alt": "Logo" }
            ] }
        });
        let result = execute(&args, &ctx).unwrap();
        assert!(
            result
                .output
                .contains("Word document: 3 blocks, 1 heading, 1 image"),
            "{}",
            result.output
        );
        assert!(
            result.output.contains("Checks: no findings."),
            "{}",
            result.output
        );
        let bytes = std::fs::read(&target).unwrap();
        assert!(entry_names(&bytes).contains(&String::from("word/media/image1.png")));

        let missing = json!({
            "filePath": dir.join("broken.docx").to_string_lossy(),
            "spec": { "format": "docx", "content": [{ "type": "image", "path": "absent.png", "alt": "x" }] }
        });
        let error = execute(&missing, &ctx).unwrap_err().to_string();
        assert!(error.contains("absent.png"), "{error}");
        assert!(!dir.join("broken.docx").exists());
    }

    #[test]
    fn writes_valid_pptx_zip() {
        let dir = temp_dir("pptx");
        let target = dir.join("out.pptx");
        let ctx = ctx_for(&dir);
        let args = json!({
            "filePath": target.to_string_lossy(),
            "spec": {
                "format": "pptx",
                "slides": [
                    { "title": "Greetings", "content": [{ "type": "bullets", "items": ["first", "second"] }] }
                ]
            }
        });
        execute(&args, &ctx).unwrap();
        let bytes = std::fs::read(&target).unwrap();
        let names = entry_names(&bytes);
        assert!(names.contains(&String::from("ppt/presentation.xml")));
        assert!(names.contains(&String::from("ppt/slides/slide1.xml")));
        assert!(names.contains(&String::from("ppt/slides/_rels/slide1.xml.rels")));
        let slide = entry_text(&bytes, "ppt/slides/slide1.xml");
        assert!(slide.contains("Greetings"));
        assert!(slide.contains("first"));
        assert!(slide.contains("second"));
    }

    #[test]
    fn edits_existing_docx() {
        let dir = temp_dir("docx-edit");
        let target = dir.join("out.docx");
        let ctx = ctx_for(&dir);
        let create = json!({
            "filePath": target.to_string_lossy(),
            "spec": {
                "format": "docx",
                "paragraphs": [{ "type": "paragraph", "text": "Hello World" }]
            }
        });
        execute(&create, &ctx).unwrap();

        let edit = json!({
            "filePath": target.to_string_lossy(),
            "spec": {
                "format": "docx",
                "mode": "edit",
                "operations": [
                    { "type": "replaceText", "find": "Hello World", "replace": "Goodbye" },
                    { "type": "appendParagraphs", "paragraphs": [{ "type": "heading", "level": 2, "text": "Appended" }] }
                ]
            }
        });
        let result = execute(&edit, &ctx).unwrap();
        assert_eq!(result.metadata_json().get("existed"), Some(&json!(true)));
        let bytes = std::fs::read(&target).unwrap();
        let document = entry_text(&bytes, "word/document.xml");
        assert!(document.contains("Goodbye"));
        assert!(!document.contains("Hello World"));
        assert!(document.contains(r#"<w:pStyle w:val="Heading2"/>"#));
        assert!(document.contains("Appended"));
    }

    #[test]
    fn adds_sheets_to_existing_xlsx() {
        let dir = temp_dir("xlsx-edit");
        let target = dir.join("out.xlsx");
        let ctx = ctx_for(&dir);
        let create = json!({
            "filePath": target.to_string_lossy(),
            "spec": {
                "format": "xlsx",
                "sheets": [{ "name": "One", "data": [["keep"]] }]
            }
        });
        execute(&create, &ctx).unwrap();

        let edit = json!({
            "filePath": target.to_string_lossy(),
            "spec": {
                "format": "xlsx",
                "mode": "edit",
                "operations": [
                    { "type": "addSheets", "sheets": [{ "name": "Two", "data": [["fresh"]] }] }
                ]
            }
        });
        execute(&edit, &ctx).unwrap();
        let bytes = std::fs::read(&target).unwrap();
        let names = entry_names(&bytes);
        assert!(names.contains(&String::from("xl/worksheets/sheet2.xml")));
        assert!(entry_text(&bytes, "docProps/custom.xml").contains("Ellmgate.Generated"));
        let workbook = entry_text(&bytes, "xl/workbook.xml");
        assert!(workbook.contains(r#"name="Two""#));
        let shared = entry_text(&bytes, "xl/sharedStrings.xml");
        assert!(shared.contains("<t>keep</t>"));
        assert!(shared.contains("<t>fresh</t>"));
    }

    #[test]
    fn appends_slides_to_existing_pptx() {
        let dir = temp_dir("pptx-edit");
        let target = dir.join("out.pptx");
        let ctx = ctx_for(&dir);
        let create = json!({
            "filePath": target.to_string_lossy(),
            "spec": {
                "format": "pptx",
                "slides": [{ "title": "First" }]
            }
        });
        execute(&create, &ctx).unwrap();

        let edit = json!({
            "filePath": target.to_string_lossy(),
            "spec": {
                "format": "pptx",
                "mode": "edit",
                "operations": [
                    { "type": "appendSlides", "slides": [{ "title": "Second" }] }
                ]
            }
        });
        execute(&edit, &ctx).unwrap();
        let bytes = std::fs::read(&target).unwrap();
        let names = entry_names(&bytes);
        assert!(names.contains(&String::from("ppt/slides/slide2.xml")));
        assert!(entry_text(&bytes, "docProps/custom.xml").contains("Ellmgate.Generated"));
        let slide = entry_text(&bytes, "ppt/slides/slide2.xml");
        assert!(slide.contains("Second"));
        let view = ellmgate_office::read_view(
            ellmgate_office::Format::Pptx,
            &bytes,
            &ellmgate_office::ReadOptions::default(),
        )
        .unwrap();
        assert!(
            view.starts_with("PowerPoint presentation, 2 slides"),
            "{view}"
        );
        assert!(view.contains("First") && view.contains("Second"), "{view}");
    }

    #[test]
    fn rejects_extension_mismatch() {
        let dir = temp_dir("mismatch");
        let target = dir.join("out.txt");
        let ctx = ctx_for(&dir);
        let args = json!({
            "filePath": target.to_string_lossy(),
            "spec": { "format": "docx", "paragraphs": [] }
        });
        let error = execute(&args, &ctx).unwrap_err().to_string();
        assert!(error.contains("does not match format"));
    }

    #[test]
    fn rejects_edit_of_missing_file() {
        let dir = temp_dir("missing");
        let target = dir.join("missing.xlsx");
        let ctx = ctx_for(&dir);
        let args = json!({
            "filePath": target.to_string_lossy(),
            "spec": {
                "format": "xlsx",
                "mode": "edit",
                "operations": [{ "type": "replaceText", "find": "a", "replace": "b" }]
            }
        });
        let error = execute(&args, &ctx).unwrap_err().to_string();
        assert!(error.contains("does not exist"));
    }

    fn create_pdf(ctx: &ToolContext, target: &std::path::Path, spec: Value) {
        let args = json!({ "filePath": target.to_string_lossy(), "spec": spec });
        execute(&args, ctx).unwrap();
    }

    #[test]
    fn writes_valid_pdf() {
        let dir = temp_dir("pdf-create");
        let target = dir.join("out.pdf");
        let ctx = ctx_for(&dir);
        let args = json!({
            "filePath": target.to_string_lossy(),
            "spec": {
                "format": "pdf",
                "metadata": { "title": "Report", "author": "Ellmgate" },
                "pages": [{
                    "content": [
                        { "type": "heading", "level": 1, "text": "Title" },
                        { "type": "text", "text": "Hello World", "fontSize": 12, "bold": true },
                        { "type": "table", "rows": [["a", "b"], ["c", "d"]] },
                        { "type": "pageBreak" },
                        { "type": "text", "text": "Second page" }
                    ]
                }]
            }
        });
        let result = execute(&args, &ctx).unwrap();
        assert_eq!(result.metadata_json().get("existed"), Some(&json!(false)));
        assert!(result.output.contains("with the basic PDF writer"));
        let bytes = std::fs::read(&target).unwrap();
        assert!(bytes.starts_with(b"%PDF-"));
        let doc = Document::load_mem(&bytes).unwrap();
        assert_eq!(doc.get_pages().len(), 2);
        let info_id = doc.trailer.get(b"Info").unwrap().as_reference().unwrap();
        let info = doc.get_dictionary(info_id).unwrap();
        assert!(info.get(b"Title").is_ok());
        assert_eq!(
            info.get(b"Ellmgate.Generated").unwrap().as_str().unwrap(),
            b"true"
        );
    }

    #[test]
    fn a_flow_pdf_without_the_enterprise_renderer_uses_the_basic_writer_and_says_what_it_left_out()
    {
        let dir = temp_dir("pdf-flow-basic");
        let target = dir.join("flow.pdf");
        let ctx = ctx_for(&dir);
        let args = json!({
            "filePath": target.to_string_lossy(),
            "spec": {
                "format": "pdf",
                "properties": { "title": "Review" },
                "content": [
                    "# Summary\n\nExposure fell.",
                    { "type": "chart", "chart": { "type": "column", "categories": ["Q1"], "series": [{ "name": "A", "values": [1] }] } }
                ]
            }
        });
        let result = execute(&args, &ctx).unwrap();
        assert!(
            result.output.contains("basic PDF writer"),
            "{}",
            result.output
        );
        assert!(
            result.output.contains("Left out: charts"),
            "{}",
            result.output
        );
        assert!(
            result.output.contains("Enterprise document rendering"),
            "{}",
            result.output
        );
        let bytes = std::fs::read(&target).unwrap();
        let text = ellmgate_office::read_view(
            ellmgate_office::Format::Pdf,
            &bytes,
            &ellmgate_office::ReadOptions::default(),
        )
        .unwrap();
        assert!(text.contains("Exposure fell."), "{text}");
    }

    #[test]
    fn merges_pdfs_combining_page_counts() {
        let dir = temp_dir("pdf-merge");
        let ctx = ctx_for(&dir);
        let first = dir.join("a.pdf");
        let second = dir.join("b.pdf");
        let target = dir.join("out.pdf");
        let single = |text: &str| json!({ "format": "pdf", "pages": [{ "content": [{ "type": "text", "text": text }] }] });
        create_pdf(&ctx, &first, single("one"));
        create_pdf(&ctx, &second, single("two"));
        create_pdf(&ctx, &target, single("seed"));

        let edit = json!({
            "filePath": target.to_string_lossy(),
            "spec": {
                "format": "pdf",
                "mode": "edit",
                "operations": [
                    { "type": "merge", "files": [first.to_string_lossy(), second.to_string_lossy()] }
                ]
            }
        });
        let result = execute(&edit, &ctx).unwrap();
        assert_eq!(result.metadata_json().get("existed"), Some(&json!(true)));
        assert!(result.output.contains("PDF edited successfully"));
        let bytes = std::fs::read(&target).unwrap();
        assert!(bytes.starts_with(b"%PDF-"));
        assert_eq!(Document::load_mem(&bytes).unwrap().get_pages().len(), 2);
    }

    #[test]
    fn rotates_pdf_pages() {
        let dir = temp_dir("pdf-rotate");
        let ctx = ctx_for(&dir);
        let target = dir.join("out.pdf");
        create_pdf(
            &ctx,
            &target,
            json!({ "format": "pdf", "pages": [{ "content": [{ "type": "text", "text": "rotate me" }] }] }),
        );

        let edit = json!({
            "filePath": target.to_string_lossy(),
            "spec": {
                "format": "pdf",
                "mode": "edit",
                "operations": [{ "type": "rotate", "pages": [1], "degrees": 90 }]
            }
        });
        execute(&edit, &ctx).unwrap();
        let bytes = std::fs::read(&target).unwrap();
        assert!(bytes.starts_with(b"%PDF-"));
        let doc = Document::load_mem(&bytes).unwrap();
        let pages = doc.get_pages();
        let page_id = pages.get(&1u32).unwrap();
        let page = doc.get_dictionary(*page_id).unwrap();
        assert_eq!(page.get(b"Rotate").unwrap().as_i64().unwrap(), 90);
    }

    #[test]
    fn splits_pdf_into_parts() {
        let dir = temp_dir("pdf-split");
        let ctx = ctx_for(&dir);
        let target = dir.join("out.pdf");
        create_pdf(
            &ctx,
            &target,
            json!({
                "format": "pdf",
                "pages": [{
                    "content": [
                        { "type": "text", "text": "p1" },
                        { "type": "pageBreak" },
                        { "type": "text", "text": "p2" },
                        { "type": "pageBreak" },
                        { "type": "text", "text": "p3" }
                    ]
                }]
            }),
        );

        let edit = json!({
            "filePath": target.to_string_lossy(),
            "spec": {
                "format": "pdf",
                "mode": "edit",
                "operations": [{ "type": "split", "pageRanges": ["1-2", "3"] }]
            }
        });
        let result = execute(&edit, &ctx).unwrap();
        assert!(result.output.contains("_part1.pdf"));
        assert!(result.output.contains("_part2.pdf"));

        let part1 = std::fs::read(dir.join("out_part1.pdf")).unwrap();
        let part2 = std::fs::read(dir.join("out_part2.pdf")).unwrap();
        assert!(part1.starts_with(b"%PDF-"));
        assert!(part2.starts_with(b"%PDF-"));
        assert_eq!(Document::load_mem(&part1).unwrap().get_pages().len(), 2);
        assert_eq!(Document::load_mem(&part2).unwrap().get_pages().len(), 1);
    }

    #[test]
    fn adds_text_and_watermark_to_pdf() {
        let dir = temp_dir("pdf-overlay");
        let ctx = ctx_for(&dir);
        let target = dir.join("out.pdf");
        create_pdf(
            &ctx,
            &target,
            json!({ "format": "pdf", "pages": [{ "content": [{ "type": "text", "text": "base" }] }] }),
        );

        let edit = json!({
            "filePath": target.to_string_lossy(),
            "spec": {
                "format": "pdf",
                "mode": "edit",
                "operations": [
                    { "type": "addText", "text": "stamp", "page": 1, "x": 72, "y": 72, "fontSize": 10 },
                    { "type": "addWatermark", "text": "DRAFT", "opacity": 0.2 }
                ]
            }
        });
        execute(&edit, &ctx).unwrap();
        let bytes = std::fs::read(&target).unwrap();
        assert!(bytes.starts_with(b"%PDF-"));
        assert_eq!(Document::load_mem(&bytes).unwrap().get_pages().len(), 1);
    }

    fn high_ratio_package(part: &str) -> Vec<u8> {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        writer.start_file("[Content_Types].xml", options).unwrap();
        writer.write_all(b"<Types/>").unwrap();
        writer.start_file(part, options).unwrap();
        writer.write_all(&vec![b'a'; 8 * 1024 * 1024]).unwrap();
        writer.finish().unwrap().into_inner()
    }

    #[test]
    fn editing_a_high_ratio_package_is_refused_and_leaves_the_file_alone() {
        let dir = temp_dir("bomb");
        for (format, file, part, operation) in [
            (
                "xlsx",
                "bomb.xlsx",
                "xl/sharedStrings.xml",
                json!({ "type": "replaceText", "find": "a", "replace": "b" }),
            ),
            (
                "pptx",
                "bomb.pptx",
                "ppt/slides/slide1.xml",
                json!({ "type": "replaceText", "find": "a", "replace": "b" }),
            ),
        ] {
            let target = dir.join(file);
            let original = high_ratio_package(part);
            assert!(original.len() < 200 * 1024, "{}", original.len());
            std::fs::write(&target, &original).unwrap();
            let args = json!({
                "filePath": target.to_string_lossy(),
                "spec": { "format": format, "mode": "edit", "operations": [operation] }
            });
            let error = execute(&args, &ctx_for(&dir)).unwrap_err().to_string();
            assert!(error.contains("expands"), "{format}: {error}");
            assert_eq!(std::fs::read(&target).unwrap(), original);
        }
    }

    #[test]
    fn edit_inputs_over_the_size_limit_are_not_read() {
        let dir = temp_dir("oversize");
        let target = dir.join("big.xlsx");
        std::fs::write(&target, vec![0u8; 3 * 1024 * 1024]).unwrap();
        let error = read_capped(&target, 2 * 1024 * 1024)
            .unwrap_err()
            .to_string();
        assert!(error.contains("are not edited"), "{error}");
        assert_eq!(
            read_capped(&target, 4 * 1024 * 1024).unwrap().len(),
            3 * 1024 * 1024
        );
    }
}
