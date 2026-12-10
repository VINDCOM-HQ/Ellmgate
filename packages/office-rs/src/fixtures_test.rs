use std::io::{Cursor, Write};

use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

pub fn zip_of(parts: &[(&str, &[u8])]) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, data) in parts {
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        writer.start_file(*name, options).unwrap();
        writer.write_all(data).unwrap();
    }
    writer.finish().unwrap().into_inner()
}

pub fn zip_text(parts: &[(&str, &str)]) -> Vec<u8> {
    let owned: Vec<(&str, &[u8])> = parts
        .iter()
        .map(|(name, text)| (*name, text.as_bytes()))
        .collect();
    zip_of(&owned)
}

const W: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const REL: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const OFFICE_DOC: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";

fn root_rels(target: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="{REL}"><Relationship Id="rId1" Type="{OFFICE_DOC}" Target="{target}"/></Relationships>"#
    )
}

pub fn docx_with(body: &str, extra: &[(&str, &str)]) -> Vec<u8> {
    let document = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="{W}" xmlns:r="{R}" xmlns:wp="urn:wp" xmlns:a="urn:a"><w:body>{body}<w:sectPr/></w:body></w:document>"#
    );
    let rels = root_rels("word/document.xml");
    let mut parts: Vec<(&str, &str)> = vec![
        ("[Content_Types].xml", "<Types/>"),
        ("_rels/.rels", rels.as_str()),
        ("word/document.xml", document.as_str()),
    ];
    parts.extend_from_slice(extra);
    zip_text(&parts)
}

pub fn docx(body: &str) -> Vec<u8> {
    docx_with(body, &[])
}

pub fn xlsx(sheets: &[(&str, &str)], shared: &[&str], styles: Option<&str>) -> Vec<u8> {
    let sheet_entries: String = sheets
        .iter()
        .enumerate()
        .map(|(index, (name, _))| {
            format!(
                r#"<sheet name="{name}" sheetId="{}" r:id="rId{}"/>"#,
                index + 1,
                index + 1
            )
        })
        .collect();
    let workbook = format!(
        r#"<workbook xmlns="urn:x" xmlns:r="{R}"><sheets>{sheet_entries}</sheets></workbook>"#
    );
    let rel_entries: String = (1..=sheets.len())
        .map(|index| {
            format!(
                r#"<Relationship Id="rId{index}" Type="{R}/worksheet" Target="worksheets/sheet{index}.xml"/>"#
            )
        })
        .collect();
    let style_rel = if styles.is_some() {
        format!(r#"<Relationship Id="rIdS" Type="{R}/styles" Target="styles.xml"/>"#)
    } else {
        String::new()
    };
    let workbook_rels = format!(
        r#"<Relationships xmlns="{REL}">{rel_entries}<Relationship Id="rIdT" Type="{R}/sharedStrings" Target="sharedStrings.xml"/>{style_rel}</Relationships>"#
    );
    let shared_xml = format!(
        r#"<sst xmlns="urn:x">{}</sst>"#,
        shared
            .iter()
            .map(|text| format!("<si><t>{}</t></si>", crate::xml::escape(text)))
            .collect::<String>()
    );
    let sheet_xml: Vec<(String, String)> = sheets
        .iter()
        .enumerate()
        .map(|(index, (_, data))| {
            (
                format!("xl/worksheets/sheet{}.xml", index + 1),
                format!(r#"<worksheet xmlns="urn:x">{data}</worksheet>"#),
            )
        })
        .collect();
    let rels = root_rels("xl/workbook.xml");
    let mut parts: Vec<(&str, &str)> = vec![
        ("[Content_Types].xml", "<Types/>"),
        ("_rels/.rels", rels.as_str()),
        ("xl/workbook.xml", workbook.as_str()),
        ("xl/_rels/workbook.xml.rels", workbook_rels.as_str()),
        ("xl/sharedStrings.xml", shared_xml.as_str()),
    ];
    if let Some(styles) = styles {
        parts.push(("xl/styles.xml", styles));
    }
    for (name, data) in &sheet_xml {
        parts.push((name.as_str(), data.as_str()));
    }
    zip_text(&parts)
}

pub fn pptx(slides: &[&str], notes: &[(usize, &str)]) -> Vec<u8> {
    let ids: String = (1..=slides.len())
        .map(|index| format!(r#"<p:sldId id="{}" r:id="rId{index}"/>"#, 255 + index))
        .collect();
    let presentation = format!(
        r#"<p:presentation xmlns:p="urn:p" xmlns:r="{R}"><p:sldIdLst>{ids}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>"#
    );
    let rel_entries: String = (1..=slides.len())
        .map(|index| {
            format!(
                r#"<Relationship Id="rId{index}" Type="{R}/slide" Target="slides/slide{index}.xml"/>"#
            )
        })
        .collect();
    let presentation_rels =
        format!(r#"<Relationships xmlns="{REL}">{rel_entries}</Relationships>"#);
    let layout = r#"<p:sldLayout xmlns:p="urn:p"><p:cSld name="Title and Content"/></p:sldLayout>"#;
    let mut owned: Vec<(String, String)> = Vec::new();
    for (index, body) in slides.iter().enumerate() {
        let number = index + 1;
        owned.push((
            format!("ppt/slides/slide{number}.xml"),
            format!(
                r#"<p:sld xmlns:p="urn:p" xmlns:a="urn:a" xmlns:r="{R}"><p:cSld><p:spTree>{body}</p:spTree></p:cSld></p:sld>"#
            ),
        ));
        let note = notes
            .iter()
            .find(|(slide, _)| *slide == number)
            .map(|(_, text)| *text);
        let note_rel = note
            .map(|_| {
                format!(
                    r#"<Relationship Id="rId2" Type="{R}/notesSlide" Target="../notesSlides/notesSlide{number}.xml"/>"#
                )
            })
            .unwrap_or_default();
        owned.push((
            format!("ppt/slides/_rels/slide{number}.xml.rels"),
            format!(
                r#"<Relationships xmlns="{REL}"><Relationship Id="rId1" Type="{R}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>{note_rel}</Relationships>"#
            ),
        ));
        if let Some(text) = note {
            owned.push((
                format!("ppt/notesSlides/notesSlide{number}.xml"),
                format!(
                    r#"<p:notes xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image"/><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>{}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>"#,
                    crate::xml::escape(text)
                ),
            ));
        }
    }
    let rels = root_rels("ppt/presentation.xml");
    let mut parts: Vec<(&str, &str)> = vec![
        ("[Content_Types].xml", "<Types/>"),
        ("_rels/.rels", rels.as_str()),
        ("ppt/presentation.xml", presentation.as_str()),
        (
            "ppt/_rels/presentation.xml.rels",
            presentation_rels.as_str(),
        ),
        ("ppt/slideLayouts/slideLayout1.xml", layout),
    ];
    for (name, data) in &owned {
        parts.push((name.as_str(), data.as_str()));
    }
    zip_text(&parts)
}

pub fn pdf(pages: &[&str]) -> Vec<u8> {
    use lopdf::content::{Content, Operation};
    use lopdf::{Document, Object, Stream, dictionary};

    let mut doc = Document::with_version("1.7");
    let pages_id = doc.new_object_id();
    let font_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica",
        "Encoding" => "WinAnsiEncoding",
    });
    let resources_id = doc.add_object(dictionary! {
        "Font" => dictionary! { "F1" => font_id },
    });
    let mut kids = Vec::new();
    for text in pages {
        let content = Content {
            operations: vec![
                Operation::new("BT", vec![]),
                Operation::new("Tf", vec!["F1".into(), 12.into()]),
                Operation::new("Td", vec![72.into(), 700.into()]),
                Operation::new("Tj", vec![Object::string_literal(*text)]),
                Operation::new("ET", vec![]),
            ],
        };
        let content_id = doc.add_object(Stream::new(dictionary! {}, content.encode().unwrap()));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "Contents" => content_id,
            "Resources" => resources_id,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
        });
        kids.push(page_id.into());
    }
    let count = kids.len() as i64;
    doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => kids, "Count" => count }),
    );
    let catalog_id = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", catalog_id);
    let info_id = doc.add_object(dictionary! { "Title" => Object::string_literal("Fixture pack") });
    doc.trailer.set("Info", info_id);
    let mut out = Vec::new();
    doc.save_to(&mut out).unwrap();
    out
}
