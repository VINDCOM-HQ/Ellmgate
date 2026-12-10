mod parts;
mod render;
mod spec;

use std::collections::HashMap;

use serde_json::Value;

use crate::assets::Assets;
use crate::error::Result;
use crate::package::Package;
use crate::write::{Finding, Written, plural};
use crate::xml::escape;
use parts::{HEAD, LAYOUTS};
use render::{Canvas, Shared, check_size};

const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PRESENTATION: &str =
    "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml";
const SLIDE: &str = "application/vnd.openxmlformats-officedocument.presentationml.slide+xml";
const LAYOUT: &str = "application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml";
const MASTER: &str = "application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml";
const NOTES_MASTER: &str =
    "application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml";
const NOTES: &str = "application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml";
const THEME: &str = "application/vnd.openxmlformats-officedocument.theme+xml";
const PRES_PROPS: &str =
    "application/vnd.openxmlformats-officedocument.presentationml.presProps+xml";
const VIEW_PROPS: &str =
    "application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml";
const TABLE_STYLES: &str =
    "application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml";
const CHART: &str = "application/vnd.openxmlformats-officedocument.drawingml.chart+xml";
const CORE: &str = "application/vnd.openxmlformats-package.core-properties+xml";
const APP: &str = "application/vnd.openxmlformats-officedocument.extended-properties+xml";

fn rels(entries: &[(String, &str, String, bool)]) -> String {
    let body: String = entries
        .iter()
        .map(|(id, kind, target, external)| {
            let kind = match *kind {
                "core-properties" => String::from("http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties"),
                "package" => format!("{REL}/package"),
                other => format!("{REL}/{other}"),
            };
            let mode = if *external { r#" TargetMode="External""# } else { "" };
            format!(r#"<Relationship Id="{id}" Type="{kind}" Target="{}"{mode}/>"#, escape(target))
        })
        .collect();
    format!(
        r#"{HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{body}</Relationships>"#
    )
}

fn entry(id: &str, kind: &'static str, target: &str) -> (String, &'static str, String, bool) {
    (id.to_string(), kind, target.to_string(), false)
}

pub(crate) fn referenced(spec: &Value) -> Vec<String> {
    spec::parse(spec)
        .map(|deck| spec::pictures(&deck))
        .unwrap_or_default()
}

pub(crate) fn create(spec_value: &Value, assets: &dyn Assets) -> Result<Written> {
    let deck = spec::parse(spec_value)?;
    let width = if deck.wide { 12_192_000 } else { 9_144_000 };
    let height = 6_858_000;
    check_size(width, height)?;
    let mut shared = Shared {
        assets,
        media: Vec::new(),
        by_path: HashMap::new(),
        charts: Vec::new(),
    };
    let mut outputs = Vec::new();
    for (index, slide) in deck.slides.iter().enumerate() {
        outputs.push(Canvas::new(&deck, index + 1, &mut shared).render(slide)?);
    }
    let has_notes = deck.slides.iter().any(|slide| slide.notes.is_some());
    let mut package = Package::default();
    package.set("[Content_Types].xml", Vec::new());
    let mut overrides: Vec<(String, &'static str)> = Vec::new();
    let mut add = |package: &mut Package, name: &str, data: Vec<u8>, kind: Option<&'static str>| {
        if let Some(kind) = kind {
            overrides.push((format!("/{name}"), kind));
        }
        package.set(name, data);
    };
    add(
        &mut package,
        "_rels/.rels",
        rels(&[
            entry("rId1", "officeDocument", "ppt/presentation.xml"),
            entry("rId2", "core-properties", "docProps/core.xml"),
            entry("rId3", "extended-properties", "docProps/app.xml"),
        ])
        .into_bytes(),
        None,
    );
    add(
        &mut package,
        "ppt/presentation.xml",
        parts::presentation(deck.slides.len(), has_notes, width, height).into_bytes(),
        Some(PRESENTATION),
    );
    let mut presentation_rels = vec![
        entry("rId1", "slideMaster", "slideMasters/slideMaster1.xml"),
        entry("rId2", "theme", "theme/theme1.xml"),
        entry("rId4", "presProps", "presProps.xml"),
        entry("rId5", "viewProps", "viewProps.xml"),
        entry("rId6", "tableStyles", "tableStyles.xml"),
    ];
    if has_notes {
        presentation_rels.push(entry(
            "rId3",
            "notesMaster",
            "notesMasters/notesMaster1.xml",
        ));
    }
    for index in 0..deck.slides.len() {
        presentation_rels.push(entry(
            &format!("rId{}", 100 + index),
            "slide",
            &format!("slides/slide{}.xml", index + 1),
        ));
    }
    add(
        &mut package,
        "ppt/_rels/presentation.xml.rels",
        rels(&presentation_rels).into_bytes(),
        None,
    );
    add(
        &mut package,
        "ppt/theme/theme1.xml",
        parts::theme(&deck.palette, "Ellmgate").into_bytes(),
        Some(THEME),
    );
    add(
        &mut package,
        "ppt/slideMasters/slideMaster1.xml",
        parts::master(&deck.palette, width, height).into_bytes(),
        Some(MASTER),
    );
    let mut master_rels: Vec<_> = (0..LAYOUTS.len())
        .map(|index| {
            entry(
                &format!("rId{}", index + 1),
                "slideLayout",
                &format!("../slideLayouts/slideLayout{}.xml", index + 1),
            )
        })
        .collect();
    master_rels.push(entry(
        &format!("rId{}", LAYOUTS.len() + 1),
        "theme",
        "../theme/theme1.xml",
    ));
    add(
        &mut package,
        "ppt/slideMasters/_rels/slideMaster1.xml.rels",
        rels(&master_rels).into_bytes(),
        None,
    );
    for (index, definition) in LAYOUTS.iter().enumerate() {
        add(
            &mut package,
            &format!("ppt/slideLayouts/slideLayout{}.xml", index + 1),
            parts::layout(definition).into_bytes(),
            Some(LAYOUT),
        );
        add(
            &mut package,
            &format!("ppt/slideLayouts/_rels/slideLayout{}.xml.rels", index + 1),
            rels(&[entry(
                "rId1",
                "slideMaster",
                "../slideMasters/slideMaster1.xml",
            )])
            .into_bytes(),
            None,
        );
    }
    if has_notes {
        add(
            &mut package,
            "ppt/notesMasters/notesMaster1.xml",
            parts::notes_master().into_bytes(),
            Some(NOTES_MASTER),
        );
        add(
            &mut package,
            "ppt/notesMasters/_rels/notesMaster1.xml.rels",
            rels(&[entry("rId1", "theme", "../theme/theme2.xml")]).into_bytes(),
            None,
        );
        add(
            &mut package,
            "ppt/theme/theme2.xml",
            parts::theme(&deck.palette, "Notes").into_bytes(),
            Some(THEME),
        );
    }
    let mut findings: Vec<Finding> = Vec::new();
    for (index, (output, slide)) in outputs.into_iter().zip(&deck.slides).enumerate() {
        let number = index + 1;
        let mut slide_rels = vec![entry(
            "rId1",
            "slideLayout",
            &format!("../slideLayouts/slideLayout{}.xml", output.layout + 1),
        )];
        if let Some(notes) = &slide.notes {
            slide_rels.push(entry(
                "rId2",
                "notesSlide",
                &format!("../notesSlides/notesSlide{number}.xml"),
            ));
            add(
                &mut package,
                &format!("ppt/notesSlides/notesSlide{number}.xml"),
                parts::notes_slide(notes).into_bytes(),
                Some(NOTES),
            );
            add(
                &mut package,
                &format!("ppt/notesSlides/_rels/notesSlide{number}.xml.rels"),
                rels(&[
                    entry("rId1", "notesMaster", "../notesMasters/notesMaster1.xml"),
                    entry("rId2", "slide", &format!("../slides/slide{number}.xml")),
                ])
                .into_bytes(),
                None,
            );
        }
        slide_rels.extend(output.rels);
        add(
            &mut package,
            &format!("ppt/slides/slide{number}.xml"),
            output.xml.into_bytes(),
            Some(SLIDE),
        );
        add(
            &mut package,
            &format!("ppt/slides/_rels/slide{number}.xml.rels"),
            rels(&slide_rels).into_bytes(),
            None,
        );
        findings.extend(output.findings);
    }
    for (name, image) in &shared.media {
        add(&mut package, name, image.bytes.clone(), None);
    }
    for chart in &shared.charts {
        let number = chart.number;
        add(
            &mut package,
            &format!("ppt/charts/chart{number}.xml"),
            chart.xml.clone().into_bytes(),
            Some(CHART),
        );
        add(
            &mut package,
            &format!("ppt/charts/_rels/chart{number}.xml.rels"),
            rels(&[entry(
                "rId1",
                "package",
                &format!("../embeddings/Microsoft_Excel_Worksheet{number}.xlsx"),
            )])
            .into_bytes(),
            None,
        );
        add(
            &mut package,
            &format!("ppt/embeddings/Microsoft_Excel_Worksheet{number}.xlsx"),
            chart.workbook.clone(),
            None,
        );
    }
    add(
        &mut package,
        "ppt/presProps.xml",
        parts::pres_props().into_bytes(),
        Some(PRES_PROPS),
    );
    add(
        &mut package,
        "ppt/viewProps.xml",
        parts::view_props().into_bytes(),
        Some(VIEW_PROPS),
    );
    add(
        &mut package,
        "ppt/tableStyles.xml",
        parts::table_styles().into_bytes(),
        Some(TABLE_STYLES),
    );
    let element = |tag: &str, value: &Option<String>| {
        value
            .as_ref()
            .map(|text| format!("<{tag}>{}</{tag}>", escape(text)))
            .unwrap_or_default()
    };
    add(&mut package, "docProps/core.xml", format!(
        r#"{HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">{}{}{}<cp:lastModifiedBy>Ellmgate</cp:lastModifiedBy></cp:coreProperties>"#,
        element("dc:title", &deck.title),
        element("dc:subject", &deck.subject),
        element("dc:creator", &deck.author)
    ).into_bytes(), Some(CORE));
    add(&mut package, "docProps/app.xml", format!(
        r#"{HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Ellmgate</Application><Slides>{}</Slides><Notes>{}</Notes></Properties>"#,
        deck.slides.len(),
        deck.slides.iter().filter(|slide| slide.notes.is_some()).count()
    ).into_bytes(), Some(APP));
    let override_xml: String = overrides
        .iter()
        .map(|(name, kind)| format!(r#"<Override PartName="{name}" ContentType="{kind}"/>"#))
        .collect();
    package.set("[Content_Types].xml", format!(
        r#"{HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="gif" ContentType="image/gif"/><Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/>{override_xml}</Types>"#
    ).into_bytes());
    let notes = deck
        .slides
        .iter()
        .filter(|slide| slide.notes.is_some())
        .count();
    let mut summary = vec![
        plural(deck.slides.len(), "slide", "slides"),
        String::from(if deck.wide { "16:9" } else { "4:3" }),
        format!("theme {}", deck.palette.name),
    ];
    if !shared.charts.is_empty() {
        summary.push(plural(shared.charts.len(), "chart", "charts"));
    }
    if !shared.media.is_empty() {
        summary.push(plural(shared.media.len(), "image", "images"));
    }
    if notes > 0 {
        summary.push(format!("notes on {}", plural(notes, "slide", "slides")));
    }
    Ok(Written {
        bytes: package.to_bytes()?,
        summary: format!("PowerPoint presentation: {}", summary.join(", ")),
        findings,
        units: deck.slides.len(),
    })
}

#[cfg(test)]
#[path = "create_tests.rs"]
mod tests;
