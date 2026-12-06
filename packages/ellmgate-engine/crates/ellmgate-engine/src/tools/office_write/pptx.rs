use super::*;

pub(super) fn pptx_content_types(slide_count: usize) -> String {
    let overrides: String = (0..slide_count)
        .map(|i| {
            format!(
                r#"  <Override PartName="/ppt/slides/slide{}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>"#,
                i + 1
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
{overrides}
</Types>"#
    )
}

pub(super) fn pptx_root_rels() -> String {
    String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>"#,
    )
}

pub(super) fn pptx_app_props() -> String {
    String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
  <Application>Ellmgate</Application>
</Properties>"#,
    )
}

pub(super) fn pptx_core_props() -> String {
    let now = now_w3cdtf();
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:creator>Ellmgate</dc:creator>
  <dcterms:created xsi:type="dcterms:W3CDTF">{now}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">{now}</dcterms:modified>
</cp:coreProperties>"#
    )
}

pub(super) fn pptx_presentation(slide_count: usize) -> String {
    let slide_list: String = (0..slide_count)
        .map(|i| format!(r#"    <p:sldId id="{}" r:id="rId{}"/>"#, 256 + i, 2 + i))
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst>
    <p:sldMasterId id="2147483648" r:id="rId1"/>
  </p:sldMasterIdLst>
  <p:sldIdLst>
{slide_list}
  </p:sldIdLst>
  <p:sldSz cx="9144000" cy="6858000"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>"#
    )
}

pub(super) fn pptx_presentation_rels(slide_count: usize) -> String {
    let slide_rels: String = (0..slide_count)
        .map(|i| {
            format!(
                r#"  <Relationship Id="rId{}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide{}.xml"/>"#,
                2 + i,
                i + 1
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
{slide_rels}
  <Relationship Id="rId{}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/presProps" Target="presProps.xml"/>
  <Relationship Id="rId{}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
</Relationships>"#,
        2 + slide_count,
        3 + slide_count
    )
}

pub(super) fn pptx_pres_props() -> String {
    String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentationPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>"#,
    )
}

pub(super) fn pptx_slide_master() -> String {
    String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg>
      <p:bgPr>
        <a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>
        <a:effectLst/>
      </p:bgPr>
    </p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst>
    <p:sldLayoutId id="2147483649" r:id="rId1"/>
  </p:sldLayoutIdLst>
</p:sldMaster>"#,
    )
}

pub(super) fn pptx_slide_master_rels() -> String {
    String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>"#,
    )
}

pub(super) fn pptx_slide_layout() -> String {
    String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">
  <p:cSld name="Blank">
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
    </p:spTree>
  </p:cSld>
</p:sldLayout>"#,
    )
}

pub(super) fn pptx_slide_layout_rels() -> String {
    String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>"#,
    )
}

pub(super) fn pptx_theme() -> String {
    String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme">
  <a:themeElements>
    <a:clrScheme name="Office">
      <a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>
      <a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="44546A"/></a:dk2>
      <a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>
      <a:accent1><a:srgbClr val="4472C4"/></a:accent1>
      <a:accent2><a:srgbClr val="ED7D31"/></a:accent2>
      <a:accent3><a:srgbClr val="A5A5A5"/></a:accent3>
      <a:accent4><a:srgbClr val="FFC000"/></a:accent4>
      <a:accent5><a:srgbClr val="5B9BD5"/></a:accent5>
      <a:accent6><a:srgbClr val="70AD47"/></a:accent6>
      <a:hlink><a:srgbClr val="0563C1"/></a:hlink>
      <a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Office">
      <a:majorFont><a:latin typeface="Calibri Light"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>
      <a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Office">
      <a:fillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      </a:fillStyleLst>
      <a:lnStyleLst>
        <a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
        <a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
        <a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
      </a:lnStyleLst>
      <a:effectStyleLst>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
      </a:effectStyleLst>
      <a:bgFillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      </a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>"#,
    )
}

pub(super) fn pptx_slide_rels() -> String {
    String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>"#,
    )
}

pub(super) fn write_pptx(path: &std::path::Path, spec: &Value) -> anyhow::Result<()> {
    let slides = spec
        .get("slides")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let slide_count = slides.len();

    let mut entries = ZipEntries::new();
    entry_set(
        &mut entries,
        "[Content_Types].xml",
        pptx_content_types(slide_count).into_bytes(),
    );
    entry_set(&mut entries, "_rels/.rels", pptx_root_rels().into_bytes());
    entry_set(
        &mut entries,
        "docProps/app.xml",
        pptx_app_props().into_bytes(),
    );
    entry_set(
        &mut entries,
        "docProps/core.xml",
        pptx_core_props().into_bytes(),
    );
    entry_set(
        &mut entries,
        "ppt/presentation.xml",
        pptx_presentation(slide_count).into_bytes(),
    );
    entry_set(
        &mut entries,
        "ppt/_rels/presentation.xml.rels",
        pptx_presentation_rels(slide_count).into_bytes(),
    );
    entry_set(
        &mut entries,
        "ppt/presProps.xml",
        pptx_pres_props().into_bytes(),
    );
    entry_set(
        &mut entries,
        "ppt/slideMasters/slideMaster1.xml",
        pptx_slide_master().into_bytes(),
    );
    entry_set(
        &mut entries,
        "ppt/slideMasters/_rels/slideMaster1.xml.rels",
        pptx_slide_master_rels().into_bytes(),
    );
    entry_set(
        &mut entries,
        "ppt/slideLayouts/slideLayout1.xml",
        pptx_slide_layout().into_bytes(),
    );
    entry_set(
        &mut entries,
        "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
        pptx_slide_layout_rels().into_bytes(),
    );
    entry_set(
        &mut entries,
        "ppt/theme/theme1.xml",
        pptx_theme().into_bytes(),
    );

    for (i, slide) in slides.iter().enumerate() {
        entry_set(
            &mut entries,
            &format!("ppt/slides/slide{}.xml", i + 1),
            build_slide_xml(slide).into_bytes(),
        );
        entry_set(
            &mut entries,
            &format!("ppt/slides/_rels/slide{}.xml.rels", i + 1),
            pptx_slide_rels().into_bytes(),
        );
    }

    let bytes = write_zip_entries(&entries)?;
    write_file(path, &bytes)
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
    let data = crate::tools::path_guard::read_file(path)?;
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
