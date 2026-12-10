use super::*;

pub(super) fn pptx_slide_rels() -> String {
    String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>"#,
    )
}

pub(super) fn slide_filenames(entries: &ZipEntries) -> anyhow::Result<Vec<String>> {
    let pattern = Regex::new(r"^ppt/slides/slide(\d+)\.xml$")?;
    let mut numbered: Vec<(i64, String)> = entries
        .iter()
        .filter_map(|(name, _)| {
            pattern
                .captures(name)
                .and_then(|caps| caps.get(1))
                .and_then(|group| group.as_str().parse::<i64>().ok())
                .map(|number| (number, name.clone()))
        })
        .collect();
    numbered.sort_by_key(|(number, _)| *number);
    Ok(numbered.into_iter().map(|(_, name)| name).collect())
}

pub(super) fn pptx_replace_text(
    entries: &mut ZipEntries,
    find: &str,
    replace: &str,
    slide_index: Option<i64>,
) -> anyhow::Result<()> {
    let slide_files = slide_filenames(entries)?;
    let text_pattern = Regex::new(r"(?s)(<a:t[^>]*>)(.*?)(</a:t>)")?;
    for (i, filename) in slide_files.iter().enumerate() {
        if let Some(index) = slide_index
            && i as i64 != index
        {
            continue;
        }
        if let Some(xml) = entry_string(entries, filename) {
            let modified = replace_text_in_tags(&xml, &text_pattern, find, replace);
            entry_set(entries, filename, modified.into_bytes());
        }
    }
    Ok(())
}

pub(super) fn pptx_append_slides(entries: &mut ZipEntries, slides: &[Value]) -> anyhow::Result<()> {
    let existing = slide_filenames(entries)?;
    let existing_count = existing.len();

    for (i, slide) in slides.iter().enumerate() {
        let number = existing_count + i + 1;
        entry_set(
            entries,
            &format!("ppt/slides/slide{number}.xml"),
            build_slide_xml(slide).into_bytes(),
        );
        entry_set(
            entries,
            &format!("ppt/slides/_rels/slide{number}.xml.rels"),
            pptx_slide_rels().into_bytes(),
        );
    }

    if let Some(content_types) = entry_string(entries, "[Content_Types].xml") {
        let new_overrides: String = (0..slides.len())
            .map(|i| {
                let number = existing_count + i + 1;
                format!(
                    r#"  <Override PartName="/ppt/slides/slide{number}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>"#
                )
            })
            .collect::<Vec<_>>()
            .join("\n");
        let updated = replace_first(
            &content_types,
            "</Types>",
            &format!("{new_overrides}\n</Types>"),
        );
        entry_set(entries, "[Content_Types].xml", updated.into_bytes());
    }

    if let Some(presentation) = entry_string(entries, "ppt/presentation.xml") {
        let sld_pattern = Regex::new(r#"sldId id="(\d+)""#)?;
        let rid_pattern = Regex::new(r#"r:id="rId(\d+)""#)?;
        let max_sld = max_captured_number(&presentation, &sld_pattern, 255);
        let max_rid = max_captured_number(&presentation, &rid_pattern, 1);

        let new_refs: String = (0..slides.len())
            .map(|i| {
                format!(
                    r#"    <p:sldId id="{}" r:id="rId{}"/>"#,
                    max_sld + 1 + i as i64,
                    max_rid + 1 + i as i64
                )
            })
            .collect::<Vec<_>>()
            .join("\n");
        let updated = replace_first(
            &presentation,
            "</p:sldIdLst>",
            &format!("{new_refs}\n  </p:sldIdLst>"),
        );
        entry_set(entries, "ppt/presentation.xml", updated.into_bytes());

        if let Some(rels) = entry_string(entries, "ppt/_rels/presentation.xml.rels") {
            let new_rels: String = (0..slides.len())
                .map(|i| {
                    let rid = max_rid + 1 + i as i64;
                    let number = existing_count + i + 1;
                    format!(
                        r#"  <Relationship Id="rId{rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide{number}.xml"/>"#
                    )
                })
                .collect::<Vec<_>>()
                .join("\n");
            let updated_rels = replace_first(
                &rels,
                "</Relationships>",
                &format!("{new_rels}\n</Relationships>"),
            );
            entry_set(
                entries,
                "ppt/_rels/presentation.xml.rels",
                updated_rels.into_bytes(),
            );
        }
    }

    Ok(())
}

pub(super) fn edit_pptx(path: &std::path::Path, spec: &Value) -> anyhow::Result<()> {
    let data = read_office_input(path)?;
    let mut entries = read_zip_entries(&data)?;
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
                let slide_index = operation.get("slideIndex").and_then(Value::as_i64);
                pptx_replace_text(&mut entries, find, replace, slide_index)?;
            }
            Some("appendSlides") => {
                let slides = operation
                    .get("slides")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                pptx_append_slides(&mut entries, &slides)?;
            }
            _ => {}
        }
    }

    let bytes = write_zip_entries(&entries)?;
    write_file(path, &bytes)
}
