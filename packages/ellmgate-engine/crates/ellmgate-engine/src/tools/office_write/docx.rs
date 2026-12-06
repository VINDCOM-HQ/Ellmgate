use super::*;

pub(super) fn docx_level(paragraph: &Value) -> i64 {
    paragraph
        .get("level")
        .and_then(|value| value.as_i64().or_else(|| value.as_f64().map(|n| n as i64)))
        .unwrap_or(1)
        .clamp(1, 6)
}

pub(super) fn docx_table_to_xml(rows: &[Vec<String>]) -> String {
    if rows.is_empty() {
        return String::new();
    }
    let body: String = rows
        .iter()
        .map(|row| {
            let cells: String = row
                .iter()
                .map(|cell| {
                    format!(
                        r#"<w:tc><w:p><w:r><w:t>{}</w:t></w:r></w:p></w:tc>"#,
                        escape_xml(cell)
                    )
                })
                .collect();
            format!(r#"<w:tr>{cells}</w:tr>"#)
        })
        .collect();
    format!(r#"<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/></w:tblPr>{body}</w:tbl>"#)
}

pub(super) fn docx_paragraph_to_xml(paragraph: &Value) -> String {
    match paragraph
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("paragraph")
    {
        "heading" => {
            let level = docx_level(paragraph);
            let text = escape_xml(paragraph.get("text").and_then(Value::as_str).unwrap_or(""));
            format!(
                r#"<w:p><w:pPr><w:pStyle w:val="Heading{level}"/></w:pPr><w:r><w:t>{text}</w:t></w:r></w:p>"#
            )
        }
        "table" => docx_table_to_xml(&rows_of(paragraph.get("rows").unwrap_or(&Value::Null))),
        _ => {
            let text = escape_xml(paragraph.get("text").and_then(Value::as_str).unwrap_or(""));
            format!(r#"<w:p><w:r><w:t>{text}</w:t></w:r></w:p>"#)
        }
    }
}

pub(super) fn docx_content_types() -> String {
    String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>"#,
    )
}

pub(super) fn docx_root_rels() -> String {
    String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#,
    )
}

pub(super) fn docx_document_rels() -> String {
    String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"#,
    )
}

pub(super) fn docx_styles() -> String {
    String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:outlineLvl w:val="0"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="32"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:outlineLvl w:val="1"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="28"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:outlineLvl w:val="2"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="26"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading4">
    <w:name w:val="heading 4"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:outlineLvl w:val="3"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="24"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading5">
    <w:name w:val="heading 5"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:outlineLvl w:val="4"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="22"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading6">
    <w:name w:val="heading 6"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:outlineLvl w:val="5"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="20"/></w:rPr>
  </w:style>
</w:styles>"#,
    )
}

pub(super) fn write_docx(path: &std::path::Path, spec: &Value) -> anyhow::Result<()> {
    let paragraphs = spec
        .get("paragraphs")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let body: String = paragraphs.iter().map(docx_paragraph_to_xml).collect();
    let document = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
{body}
    <w:sectPr>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>"#
    );

    let mut entries = ZipEntries::new();
    entry_set(
        &mut entries,
        "[Content_Types].xml",
        docx_content_types().into_bytes(),
    );
    entry_set(&mut entries, "_rels/.rels", docx_root_rels().into_bytes());
    entry_set(
        &mut entries,
        "word/_rels/document.xml.rels",
        docx_document_rels().into_bytes(),
    );
    entry_set(&mut entries, "word/document.xml", document.into_bytes());
    entry_set(&mut entries, "word/styles.xml", docx_styles().into_bytes());

    let bytes = write_zip_entries(&entries)?;
    write_file(path, &bytes)
}

pub(super) fn edit_docx(path: &std::path::Path, spec: &Value) -> anyhow::Result<()> {
    let data = crate::tools::path_guard::read_file(path)?;
    let mut entries = read_zip_entries(&data)?;
    let text_pattern = Regex::new(r"(?s)(<w:t[^>]*>)(.*?)(</w:t>)")?;
    let operations = spec
        .get("operations")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    for operation in &operations {
        match operation.get("type").and_then(Value::as_str) {
            Some("replaceText") => {
                let find = operation.get("find").and_then(Value::as_str).unwrap_or("");
                let replace = operation
                    .get("replace")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if let Some(xml) = entry_string(&entries, "word/document.xml") {
                    let updated = replace_text_in_tags(&xml, &text_pattern, find, replace);
                    entry_set(&mut entries, "word/document.xml", updated.into_bytes());
                }
            }
            Some("appendParagraphs") => {
                let paragraphs = operation
                    .get("paragraphs")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                if let Some(xml) = entry_string(&entries, "word/document.xml") {
                    let appended: String = paragraphs.iter().map(docx_paragraph_to_xml).collect();
                    let updated = replace_first(&xml, "</w:body>", &format!("{appended}</w:body>"));
                    entry_set(&mut entries, "word/document.xml", updated.into_bytes());
                }
            }
            _ => {}
        }
    }

    let bytes = write_zip_entries(&entries)?;
    write_file(path, &bytes)
}
