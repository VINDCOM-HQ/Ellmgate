use crate::write::theme::Palette;
use crate::xml::escape;

pub(super) const W_NS: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
pub(super) const R_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
pub(super) const CODE_FONT: &str = "Consolas";

fn hex(colour: u32) -> String {
    format!("{colour:06X}")
}

fn fonts(face: &str) -> String {
    let face = escape(face);
    format!(r#"<w:rFonts w:ascii="{face}" w:hAnsi="{face}" w:eastAsia="{face}" w:cs="{face}"/>"#)
}

struct Style<'a> {
    kind: &'a str,
    id: &'a str,
    name: &'a str,
    based_on: Option<&'a str>,
    next: Option<&'a str>,
    paragraph: &'a str,
    run: String,
    extra: &'a str,
}

fn style(style: &Style<'_>) -> String {
    let based = style
        .based_on
        .map(|id| format!(r#"<w:basedOn w:val="{id}"/>"#))
        .unwrap_or_default();
    let next = style
        .next
        .map(|id| format!(r#"<w:next w:val="{id}"/>"#))
        .unwrap_or_default();
    let paragraph = if style.paragraph.is_empty() {
        String::new()
    } else {
        format!("<w:pPr>{}</w:pPr>", style.paragraph)
    };
    let run = if style.run.is_empty() {
        String::new()
    } else {
        format!("<w:rPr>{}</w:rPr>", style.run)
    };
    format!(
        r#"<w:style w:type="{}" w:styleId="{}"><w:name w:val="{}"/>{based}{next}<w:qFormat/>{}{paragraph}{run}</w:style>"#,
        style.kind, style.id, style.name, style.extra
    )
}

fn heading(level: u8, palette: &Palette) -> String {
    let (size, before, after, bold, colour) = match level {
        1 => (36, 360, 120, true, palette.primary),
        2 => (28, 280, 100, true, palette.primary),
        3 => (24, 240, 80, true, palette.text),
        4 => (22, 200, 60, true, palette.text),
        5 => (22, 160, 40, false, palette.primary),
        _ => (21, 160, 40, false, palette.muted),
    };
    let id = format!("Heading{level}");
    let name = format!("heading {level}");
    let paragraph = format!(
        r#"<w:keepNext/><w:keepLines/><w:spacing w:before="{before}" w:after="{after}"/><w:outlineLvl w:val="{}"/>"#,
        level - 1
    );
    let weight = if bold { "<w:b/><w:bCs/>" } else { "<w:i/>" };
    style(&Style {
        kind: "paragraph",
        id: &id,
        name: &name,
        based_on: Some("Normal"),
        next: Some("Normal"),
        paragraph: &paragraph,
        run: format!(
            r#"{}{weight}<w:color w:val="{}"/><w:sz w:val="{size}"/><w:szCs w:val="{size}"/>"#,
            fonts(palette.heading_font),
            hex(colour)
        ),
        extra: r#"<w:uiPriority w:val="9"/>"#,
    })
}

pub(super) fn styles_xml(palette: &Palette) -> String {
    let muted = hex(palette.muted);
    let primary = hex(palette.primary);
    let accent = hex(palette.accent);
    let simple = |kind: &str, id: &str, name: &str, paragraph: &str, run: String| {
        style(&Style {
            kind,
            id,
            name,
            based_on: if kind == "paragraph" {
                Some("Normal")
            } else {
                None
            },
            next: None,
            paragraph,
            run,
            extra: "",
        })
    };
    let mut parts = vec![
        format!(
            r#"<w:docDefaults><w:rPrDefault><w:rPr>{}<w:color w:val="{}"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-AU" w:eastAsia="en-AU" w:bidi="ar-SA"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>"#,
            fonts(palette.body_font),
            hex(palette.text)
        ),
        String::from(
            r#"<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>"#,
        ),
        String::from(
            r#"<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/></w:style>"#,
        ),
        String::from(
            r#"<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:semiHidden/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>"#,
        ),
        style(&Style {
            kind: "paragraph",
            id: "Title",
            name: "Title",
            based_on: Some("Normal"),
            next: Some("Normal"),
            paragraph: r#"<w:spacing w:before="0" w:after="120" w:line="240" w:lineRule="auto"/><w:contextualSpacing/>"#,
            run: format!(
                r#"{}<w:b/><w:color w:val="{primary}"/><w:kern w:val="28"/><w:sz w:val="56"/><w:szCs w:val="56"/>"#,
                fonts(palette.heading_font)
            ),
            extra: r#"<w:uiPriority w:val="10"/>"#,
        }),
        style(&Style {
            kind: "paragraph",
            id: "Subtitle",
            name: "Subtitle",
            based_on: Some("Normal"),
            next: Some("Normal"),
            paragraph: r#"<w:spacing w:after="240"/>"#,
            run: format!(r#"<w:color w:val="{muted}"/><w:sz w:val="28"/><w:szCs w:val="28"/>"#),
            extra: r#"<w:uiPriority w:val="11"/>"#,
        }),
    ];
    parts.extend((1..=6).map(|level| heading(level, palette)));
    parts.extend([
        simple("paragraph", "ListParagraph", "List Paragraph", r#"<w:spacing w:after="60"/><w:ind w:left="720"/><w:contextualSpacing/>"#, String::new()),
        simple("paragraph", "Lead", "Lead", r#"<w:spacing w:after="200"/>"#, format!(r#"<w:color w:val="{primary}"/><w:sz w:val="26"/><w:szCs w:val="26"/>"#)),
        simple("paragraph", "Note", "Note", "", format!(r#"<w:i/><w:color w:val="{muted}"/><w:sz w:val="20"/><w:szCs w:val="20"/>"#)),
        simple("paragraph", "Small", "Small", "", String::from(r#"<w:sz w:val="18"/><w:szCs w:val="18"/>"#)),
        simple("paragraph", "Caption", "caption", r#"<w:spacing w:before="60" w:after="240"/>"#, format!(r#"<w:i/><w:color w:val="{muted}"/><w:sz w:val="18"/><w:szCs w:val="18"/>"#)),
        simple("paragraph", "Quote", "Quote", &format!(r#"<w:pBdr><w:left w:val="single" w:sz="18" w:space="12" w:color="{accent}"/></w:pBdr><w:spacing w:before="120" w:after="120"/><w:ind w:left="567" w:right="567"/>"#), format!(r#"<w:i/><w:color w:val="{}"/>"#, hex(palette.text))),
        simple("paragraph", "CodeBlock", "Code Block", r#"<w:shd w:val="clear" w:color="auto" w:fill="F5F5F5"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:left="113" w:right="113"/>"#, format!(r#"{}<w:sz w:val="19"/><w:szCs w:val="19"/>"#, fonts(CODE_FONT))),
        simple("paragraph", "Header", "header", r#"<w:tabs><w:tab w:val="center" w:pos="4513"/><w:tab w:val="right" w:pos="9026"/></w:tabs><w:spacing w:after="0"/>"#, format!(r#"<w:color w:val="{muted}"/><w:sz w:val="18"/><w:szCs w:val="18"/>"#)),
        simple("paragraph", "Footer", "footer", r#"<w:tabs><w:tab w:val="center" w:pos="4513"/><w:tab w:val="right" w:pos="9026"/></w:tabs><w:spacing w:after="0"/>"#, format!(r#"<w:color w:val="{muted}"/><w:sz w:val="18"/><w:szCs w:val="18"/>"#)),
        simple("paragraph", "TOCHeading", "TOC Heading", r#"<w:keepNext/><w:spacing w:before="240" w:after="120"/>"#, format!(r#"{}<w:b/><w:color w:val="{primary}"/><w:sz w:val="32"/><w:szCs w:val="32"/>"#, fonts(palette.heading_font))),
        simple("paragraph", "TOC1", "toc 1", r#"<w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9016"/></w:tabs><w:spacing w:after="80"/>"#, String::from("<w:b/>")),
        simple("paragraph", "TOC2", "toc 2", r#"<w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9016"/></w:tabs><w:spacing w:after="60"/><w:ind w:left="220"/>"#, String::new()),
        simple("paragraph", "TOC3", "toc 3", r#"<w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9016"/></w:tabs><w:spacing w:after="60"/><w:ind w:left="440"/>"#, String::new()),
        simple("paragraph", "FootnoteText", "footnote text", r#"<w:spacing w:after="0" w:line="240" w:lineRule="auto"/>"#, String::from(r#"<w:sz w:val="18"/><w:szCs w:val="18"/>"#)),
        simple("character", "FootnoteReference", "footnote reference", "", String::from(r#"<w:vertAlign w:val="superscript"/>"#)),
        simple("character", "Hyperlink", "Hyperlink", "", format!(r#"<w:color w:val="{accent}"/><w:u w:val="single"/>"#)),
    ]);
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="{W_NS}">{}</w:styles>"#,
        parts.concat()
    )
}

const BULLETS: [&str; 3] = ["\u{2022}", "\u{25E6}", "\u{25AA}"];
const ORDERED: [(&str, &str); 3] = [
    ("decimal", "%{}."),
    ("lowerLetter", "%{}."),
    ("lowerRoman", "%{}."),
];

fn levels(ordered: bool) -> String {
    (0..9u32)
        .map(|level| {
            let indent = 360 + level * 360;
            let (format, text) = if ordered {
                let (format, pattern) = ORDERED[level as usize % ORDERED.len()];
                (format, pattern.replace("{}", &(level + 1).to_string()))
            } else {
                ("bullet", BULLETS[level as usize % BULLETS.len()].to_string())
            };
            format!(
                r#"<w:lvl w:ilvl="{level}"><w:start w:val="1"/><w:numFmt w:val="{format}"/><w:lvlText w:val="{text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="{}" w:hanging="360"/></w:pPr></w:lvl>"#,
                indent + 360
            )
        })
        .collect()
}

pub(super) const BULLET_ABSTRACT: u32 = 1;
pub(super) const ORDERED_ABSTRACT: u32 = 2;

pub(super) fn numbering_fragments(
    bullet: u32,
    ordered_id: u32,
    instances: &[(u32, bool, u32)],
) -> (String, String) {
    let abstracts = format!(
        r#"<w:abstractNum w:abstractNumId="{bullet}"><w:multiLevelType w:val="hybridMultilevel"/>{}</w:abstractNum><w:abstractNum w:abstractNumId="{ordered_id}"><w:multiLevelType w:val="hybridMultilevel"/>{}</w:abstractNum>"#,
        levels(false),
        levels(true)
    );
    let nums: String = instances
        .iter()
        .map(|(id, ordered, start)| {
            if *ordered {
                format!(
                    r#"<w:num w:numId="{id}"><w:abstractNumId w:val="{ordered_id}"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="{start}"/></w:lvlOverride></w:num>"#
                )
            } else {
                format!(r#"<w:num w:numId="{id}"><w:abstractNumId w:val="{bullet}"/></w:num>"#)
            }
        })
        .collect();
    (abstracts, nums)
}

pub(super) fn numbering_xml(instances: &[(u32, bool, u32)]) -> String {
    let (abstracts, nums) = numbering_fragments(BULLET_ABSTRACT, ORDERED_ABSTRACT, instances);
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="{W_NS}">{abstracts}{nums}</w:numbering>"#
    )
}

pub(super) fn settings_xml() -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="{W_NS}"><w:zoom w:percent="100"/><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/><w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat><w:themeFontLang w:val="en-AU"/></w:settings>"#
    )
}
