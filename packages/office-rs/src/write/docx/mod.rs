mod body;
mod edit;
mod styles;

pub(crate) use edit::edit;

use std::collections::HashMap;
use std::io::{Cursor, Write};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::assets::Assets;
use crate::error::Result;
use crate::flow::{Band, Block, Cover, Document, Run, parse_document};
use crate::write::{Written, invalid, plural};
use crate::xml::escape;
use body::{Body, TWIPS_PER_MM, clean, heading_outline};
use styles::{R_NS, W_NS, numbering_xml, settings_xml, styles_xml};

const REL_NS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const OFFICE_REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const DOC_NS: &str = r#"xmlns:wpc="http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture""#;
const MONTHS: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

fn civil(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(month <= 2), month, day)
}

struct Clock {
    stamp: String,
    long_date: String,
}

fn clock() -> Clock {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0);
    let days = i64::try_from(seconds / 86_400).unwrap_or(0);
    let (year, month, day) = civil(days);
    let time = seconds % 86_400;
    let month_name = MONTHS[usize::try_from(month - 1).unwrap_or(0).min(11)];
    Clock {
        stamp: format!(
            "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
            time / 3600,
            (time % 3600) / 60,
            time % 60
        ),
        long_date: format!("{day} {month_name} {year}"),
    }
}

fn twips(millimetres: f64) -> u32 {
    (millimetres * TWIPS_PER_MM).round() as u32
}

fn field(code: &str, shown: &str) -> String {
    format!(
        r#"<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> {code} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>{shown}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>"#
    )
}

fn band_text(text: &str, title: &str, date: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find('{') {
        let (before, after) = rest.split_at(start);
        if !before.is_empty() {
            out.push_str(&format!(
                r#"<w:r><w:t xml:space="preserve">{}</w:t></w:r>"#,
                escape(&clean(before))
            ));
        }
        let Some(end) = after.find('}') else {
            rest = after;
            break;
        };
        match &after[1..end] {
            "page" => out.push_str(&field("PAGE", "1")),
            "pages" => out.push_str(&field("NUMPAGES", "1")),
            "title" => out.push_str(&format!(
                r#"<w:r><w:t xml:space="preserve">{}</w:t></w:r>"#,
                escape(&clean(title))
            )),
            "date" => out.push_str(&format!(
                r#"<w:r><w:t xml:space="preserve">{}</w:t></w:r>"#,
                escape(date)
            )),
            other => out.push_str(&format!(
                r#"<w:r><w:t xml:space="preserve">{{{}}}</w:t></w:r>"#,
                escape(other)
            )),
        }
        rest = &after[end + 1..];
    }
    if !rest.is_empty() {
        out.push_str(&format!(
            r#"<w:r><w:t xml:space="preserve">{}</w:t></w:r>"#,
            escape(&clean(rest))
        ));
    }
    out
}

fn band_part(tag: &str, style: &str, band: &Band, width: u32, title: &str, date: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:{tag} xmlns:w="{W_NS}" xmlns:r="{R_NS}"><w:p><w:pPr><w:pStyle w:val="{style}"/><w:tabs><w:tab w:val="center" w:pos="{}"/><w:tab w:val="right" w:pos="{width}"/></w:tabs></w:pPr>{}<w:r><w:tab/></w:r>{}<w:r><w:tab/></w:r>{}</w:p></w:{tag}>"#,
        width / 2,
        band_text(&band.left, title, date),
        band_text(&band.centre, title, date),
        band_text(&band.right, title, date)
    )
}

fn footnotes_part(body: &mut Body<'_>, notes: &[(String, Vec<Run>)]) -> Result<String> {
    let mut out = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes xmlns:w="{W_NS}" xmlns:r="{R_NS}"><w:footnote w:type="separator" w:id="-1"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>"#
    );
    for (label, runs) in notes {
        let Some(id) = body.footnote_ids.get(label).copied() else {
            continue;
        };
        let content = body.runs(runs, "")?;
        out.push_str(&format!(
            r#"<w:footnote w:id="{id}"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r>{content}</w:p></w:footnote>"#
        ));
    }
    out.push_str("</w:footnotes>");
    Ok(out)
}

fn cover_xml(body: &mut Body<'_>, cover: &Cover) -> Result<String> {
    let mut out =
        String::from(r#"<w:p><w:pPr><w:spacing w:before="2400" w:after="0"/></w:pPr></w:p>"#);
    out.push_str(&format!(
        r#"<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr>{}</w:p>"#,
        body.runs(&[Run::plain(&cover.title)], "")?
    ));
    if let Some(subtitle) = &cover.subtitle {
        out.push_str(&format!(
            r#"<w:p><w:pPr><w:pStyle w:val="Subtitle"/></w:pPr>{}</w:p>"#,
            body.runs(&[Run::plain(subtitle)], "")?
        ));
    }
    out.push_str(&format!(
        r#"<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="12" w:space="1" w:color="{:06X}"/></w:pBdr><w:spacing w:after="480"/></w:pPr></w:p>"#,
        body.palette.accent
    ));
    for line in [&cover.author, &cover.organisation, &cover.date]
        .into_iter()
        .flatten()
    {
        out.push_str(&format!(
            r#"<w:p><w:pPr><w:spacing w:after="60"/></w:pPr>{}</w:p>"#,
            body.runs(&[Run::plain(line)], "")?
        ));
    }
    out.push_str(r#"<w:p><w:r><w:br w:type="page"/></w:r></w:p>"#);
    Ok(out)
}

fn core_xml(document: &Document, stamp: &str) -> String {
    let element = |tag: &str, value: &Option<String>| {
        value
            .as_ref()
            .map(|text| format!("<{tag}>{}</{tag}>", escape(&clean(text))))
            .unwrap_or_default()
    };
    let title = document
        .properties
        .title
        .clone()
        .or_else(|| document.cover.as_ref().map(|cover| cover.title.clone()));
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">{}{}{}{}{}<cp:lastModifiedBy>Ellmgate</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">{stamp}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">{stamp}</dcterms:modified></cp:coreProperties>"#,
        element("dc:title", &title),
        element("dc:subject", &document.properties.subject),
        element("dc:creator", &document.properties.author),
        element("cp:keywords", &document.properties.keywords),
        element("dc:description", &document.properties.description)
    )
}

fn app_xml(document: &Document) -> String {
    let company = document
        .properties
        .company
        .as_ref()
        .map(|company| format!("<Company>{}</Company>", escape(&clean(company))))
        .unwrap_or_default();
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Ellmgate</Application>{company}</Properties>"#
    )
}

fn relationship_type(kind: &str) -> String {
    match kind {
        "package" => String::from(
            "http://schemas.openxmlformats.org/officeDocument/2006/relationships/package",
        ),
        "core-properties" => String::from(
            "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
        ),
        other => format!("{OFFICE_REL}/{other}"),
    }
}

fn rels_xml(entries: &[(String, String, String, bool)]) -> String {
    let body: String = entries
        .iter()
        .map(|(id, kind, target, external)| {
            let mode = if *external {
                r#" TargetMode="External""#
            } else {
                ""
            };
            format!(
                r#"<Relationship Id="{id}" Type="{}" Target="{}"{mode}/>"#,
                relationship_type(kind),
                escape(target)
            )
        })
        .collect();
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="{REL_NS}">{body}</Relationships>"#
    )
}

struct Parts {
    entries: Vec<(String, Vec<u8>)>,
    overrides: Vec<(String, &'static str)>,
}

impl Parts {
    fn add(&mut self, name: &str, data: impl Into<Vec<u8>>, content_type: Option<&'static str>) {
        if let Some(kind) = content_type {
            self.overrides.push((format!("/{name}"), kind));
        }
        self.entries.push((name.to_string(), data.into()));
    }

    fn finish(self) -> Result<Vec<u8>> {
        let overrides: String = self
            .overrides
            .iter()
            .map(|(name, kind)| format!(r#"<Override PartName="{name}" ContentType="{kind}"/>"#))
            .collect();
        let types = format!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="gif" ContentType="image/gif"/><Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/>{overrides}</Types>"#
        );
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        let failed =
            |error: std::io::Error| invalid(format!("the document could not be packed: {error}"));
        let zip_failed = |error: zip::result::ZipError| {
            invalid(format!("the document could not be packed: {error}"))
        };
        writer
            .start_file("[Content_Types].xml", options)
            .map_err(zip_failed)?;
        writer.write_all(types.as_bytes()).map_err(failed)?;
        for (name, data) in &self.entries {
            writer
                .start_file(name.as_str(), options)
                .map_err(zip_failed)?;
            writer.write_all(data).map_err(failed)?;
        }
        Ok(writer.finish().map_err(zip_failed)?.into_inner())
    }
}

const MAIN: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
const STYLES: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml";
const SETTINGS: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml";
const NUMBERING: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml";
const FOOTNOTES: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml";
const HEADER: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml";
const FOOTER: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml";
const CHART: &str = "application/vnd.openxmlformats-officedocument.drawingml.chart+xml";
const CORE: &str = "application/vnd.openxmlformats-package.core-properties+xml";
const APP: &str = "application/vnd.openxmlformats-officedocument.extended-properties+xml";

fn count_blocks(blocks: &[Block]) -> (usize, usize, usize, usize) {
    blocks.iter().fold(
        (0, 0, 0, 0),
        |(headings, tables, images, charts), block| match block {
            Block::Heading { .. } => (headings + 1, tables, images, charts),
            Block::Table { .. } => (headings, tables + 1, images, charts),
            Block::Image { .. } => (headings, tables, images + 1, charts),
            Block::Chart { .. } => (headings, tables, images, charts + 1),
            _ => (headings, tables, images, charts),
        },
    )
}

pub(crate) fn create(spec: &Value, assets: &dyn Assets) -> Result<Written> {
    let document = parse_document(spec)?;
    let page = &document.page;
    let text_width = twips(page.text_width_mm());
    let now = clock();
    let title = document
        .properties
        .title
        .clone()
        .or_else(|| document.cover.as_ref().map(|cover| cover.title.clone()))
        .unwrap_or_default();
    let mut body = Body {
        palette: &document.palette,
        assets,
        text_width_twips: text_width,
        relationships: Vec::new(),
        media: Vec::new(),
        charts: Vec::new(),
        lists: Vec::new(),
        footnote_ids: document
            .footnotes
            .iter()
            .enumerate()
            .map(|(index, (label, _))| (label.clone(), u32::try_from(index + 1).unwrap_or(1)))
            .collect::<HashMap<_, _>>(),
        bookmarks: heading_outline(&document.blocks),
        findings: Vec::new(),
        next_drawing: 0,
        next_bookmark: 0,
        tables: 0,
        figures: 0,
        last_heading: 0,
        image_cache: HashMap::new(),
        bases: body::Bases {
            relationship_prefix: String::from("rId"),
            relationship: 100,
            ..body::Bases::default()
        },
    };
    let mut content = String::new();
    if let Some(cover) = &document.cover {
        content.push_str(&cover_xml(&mut body, cover)?);
    }
    if let Some(toc) = document.toc {
        content.push_str(&body.toc(toc.depth)?);
        content.push_str(r#"<w:p><w:r><w:br w:type="page"/></w:r></w:p>"#);
    }
    for block in &document.blocks {
        content.push_str(&body.block(block)?);
    }
    let footnotes = footnotes_part(&mut body, &document.footnotes)?;
    let mut fixed = vec![
        (
            String::from("rId1"),
            String::from("styles"),
            String::from("styles.xml"),
            false,
        ),
        (
            String::from("rId2"),
            String::from("settings"),
            String::from("settings.xml"),
            false,
        ),
        (
            String::from("rId3"),
            String::from("numbering"),
            String::from("numbering.xml"),
            false,
        ),
        (
            String::from("rId4"),
            String::from("footnotes"),
            String::from("footnotes.xml"),
            false,
        ),
    ];
    let mut references = String::new();
    if document.header.is_some() {
        fixed.push((
            String::from("rId5"),
            String::from("header"),
            String::from("header1.xml"),
            false,
        ));
        references.push_str(r#"<w:headerReference w:type="default" r:id="rId5"/>"#);
    }
    if document.footer.is_some() {
        fixed.push((
            String::from("rId6"),
            String::from("footer"),
            String::from("footer1.xml"),
            false,
        ));
        references.push_str(r#"<w:footerReference w:type="default" r:id="rId6"/>"#);
    }
    let (width, height) = (twips(page.width_mm()), twips(page.height_mm()));
    let orient = if page.landscape {
        r#" w:orient="landscape""#
    } else {
        ""
    };
    let [top, right, bottom, left] = page.margins_mm.map(twips);
    let title_page = if document.cover.is_some() {
        "<w:titlePg/>"
    } else {
        ""
    };
    let section = format!(
        r#"<w:sectPr>{references}<w:pgSz w:w="{width}" w:h="{height}"{orient}/><w:pgMar w:top="{top}" w:right="{right}" w:bottom="{bottom}" w:left="{left}" w:header="709" w:footer="709" w:gutter="0"/><w:cols w:space="708"/>{title_page}<w:docGrid w:linePitch="360"/></w:sectPr>"#
    );
    let document_xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document {DOC_NS}><w:body>{content}{section}</w:body></w:document>"#
    );
    let mut relations: Vec<(String, String, String, bool)> = fixed;
    relations.extend(body.relationships.iter().map(|rel| {
        (
            rel.id.clone(),
            rel.kind.to_string(),
            rel.target.clone(),
            rel.external,
        )
    }));
    let mut parts = Parts {
        entries: Vec::new(),
        overrides: Vec::new(),
    };
    parts.add(
        "_rels/.rels",
        rels_xml(&[
            (
                String::from("rId1"),
                String::from("officeDocument"),
                String::from("word/document.xml"),
                false,
            ),
            (
                String::from("rId2"),
                String::from("core-properties"),
                String::from("docProps/core.xml"),
                false,
            ),
            (
                String::from("rId3"),
                String::from("extended-properties"),
                String::from("docProps/app.xml"),
                false,
            ),
        ]),
        None,
    );
    parts.add("word/document.xml", document_xml, Some(MAIN));
    parts.add("word/_rels/document.xml.rels", rels_xml(&relations), None);
    parts.add(
        "word/styles.xml",
        styles_xml(&document.palette),
        Some(STYLES),
    );
    parts.add("word/settings.xml", settings_xml(), Some(SETTINGS));
    parts.add(
        "word/numbering.xml",
        numbering_xml(&body.lists),
        Some(NUMBERING),
    );
    parts.add("word/footnotes.xml", footnotes, Some(FOOTNOTES));
    if let Some(band) = &document.header {
        parts.add(
            "word/header1.xml",
            band_part("hdr", "Header", band, text_width, &title, &now.long_date),
            Some(HEADER),
        );
    }
    if let Some(band) = &document.footer {
        parts.add(
            "word/footer1.xml",
            band_part("ftr", "Footer", band, text_width, &title, &now.long_date),
            Some(FOOTER),
        );
    }
    for (name, image) in &body.media {
        parts.add(name, image.bytes.clone(), None);
    }
    for chart in &body.charts {
        let number = chart.number;
        parts.add(
            &format!("word/charts/chart{number}.xml"),
            chart.xml.clone(),
            Some(CHART),
        );
        parts.add(
            &format!("word/charts/_rels/chart{number}.xml.rels"),
            rels_xml(&[(
                String::from("rId1"),
                String::from("package"),
                format!("../embeddings/Microsoft_Excel_Worksheet{number}.xlsx"),
                false,
            )]),
            None,
        );
        parts.add(
            &format!("word/embeddings/Microsoft_Excel_Worksheet{number}.xlsx"),
            chart.workbook.clone(),
            None,
        );
    }
    parts.add(
        "docProps/core.xml",
        core_xml(&document, &now.stamp),
        Some(CORE),
    );
    parts.add("docProps/app.xml", app_xml(&document), Some(APP));
    let bytes = parts.finish()?;
    let (headings, tables, images, charts) = count_blocks(&document.blocks);
    let mut summary = vec![plural(document.blocks.len(), "block", "blocks")];
    for (count, one, many) in [
        (headings, "heading", "headings"),
        (tables, "table", "tables"),
        (images, "image", "images"),
        (charts, "chart", "charts"),
    ] {
        if count > 0 {
            summary.push(plural(count, one, many));
        }
    }
    if !document.footnotes.is_empty() {
        summary.push(plural(document.footnotes.len(), "footnote", "footnotes"));
    }
    summary.push(format!("theme {}", document.palette.name));
    Ok(Written {
        bytes,
        summary: format!("Word document: {}", summary.join(", ")),
        findings: body.findings,
        units: document.blocks.len(),
    })
}

#[cfg(test)]
#[path = "create_tests.rs"]
mod tests;
