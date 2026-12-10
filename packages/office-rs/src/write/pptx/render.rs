use std::collections::HashMap;

use crate::assets::{Assets, Image, probe};
use crate::chart::Chart;
use crate::chart::ooxml::{chart_space, chart_workbook};
use crate::error::Result;
use crate::flow::{Kpi, Run};
use crate::write::Finding;
use crate::write::invalid;
use crate::xml::escape;

use super::parts::{GROUP, HEAD, NS};
use super::spec::{Bullet, Deck, Grid, Layout, Panel, Para, Picture, Slide};

const EMU_PER_PT: f64 = 12_700.0;
const INCH: i64 = 914_400;
const MARGIN: i64 = 457_200;
const TITLE_TOP: i64 = 274_320;
const TITLE_HEIGHT: i64 = 822_960;
pub(super) const CONTENT_TOP: i64 = 1_417_320;
const BOTTOM_RESERVE: i64 = 685_800;
const GUTTER: i64 = 365_760;
const LEVEL_INDENT: i64 = 285_750;
const SLIDE_NUMBER_FIELD: &str = "{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}";

#[derive(Debug, Clone, Copy)]
pub(super) struct Rect {
    pub x: i64,
    pub y: i64,
    pub w: i64,
    pub h: i64,
}

#[derive(Clone, Copy)]
struct Style<'a> {
    size: f64,
    min: f64,
    bold: bool,
    italic: bool,
    colour: u32,
    font: &'a str,
    align: &'a str,
    anchor: &'a str,
}

pub(super) struct ChartPart {
    pub number: usize,
    pub xml: String,
    pub workbook: Vec<u8>,
}

pub(super) struct Shared<'a> {
    pub assets: &'a dyn Assets,
    pub media: Vec<(String, Image)>,
    pub by_path: HashMap<String, (String, Image)>,
    pub charts: Vec<ChartPart>,
}

pub(super) struct SlideOut {
    pub xml: String,
    pub rels: Vec<(String, &'static str, String, bool)>,
    pub layout: usize,
    pub findings: Vec<Finding>,
}

fn hex(colour: u32) -> String {
    format!("{colour:06X}")
}

fn width_factor(font: &str) -> f64 {
    match font {
        "Calibri" | "Calibri Light" => 0.48,
        "Arial" => 0.53,
        "Georgia" => 0.55,
        _ => 0.52,
    }
}

fn chars(runs: &[Run]) -> usize {
    runs.iter()
        .map(|run| run.text.chars().count())
        .sum::<usize>()
        .max(1)
}

fn needed_height(paras: &[Para], width: i64, size: f64, font: &str, bold: bool) -> f64 {
    let char_width = size * width_factor(font) * if bold { 1.07 } else { 1.0 } * EMU_PER_PT;
    paras
        .iter()
        .map(|para| {
            let indent = i64::from(para.level) * LEVEL_INDENT
                + if para.bullet == Bullet::None {
                    0
                } else {
                    LEVEL_INDENT
                };
            let available = (width - indent).max(INCH / 2) as f64;
            let per_line = (available / char_width).floor().max(1.0);
            let breaks = para.runs.iter().filter(|run| run.line_break).count() as f64;
            let lines = (chars(&para.runs) as f64 / per_line).ceil() + breaks;
            lines * size * 1.2 * EMU_PER_PT + size * 0.5 * EMU_PER_PT
        })
        .sum()
}

fn fit(paras: &[Para], rect: Rect, style: Style<'_>) -> (f64, f64) {
    let mut size = style.size;
    loop {
        let needed = needed_height(paras, rect.w, size, style.font, style.bold);
        if needed <= rect.h as f64 || size <= style.min {
            return (size, needed / rect.h.max(1) as f64);
        }
        size = (size - 1.0).max(style.min);
    }
}

fn plain(text: &str) -> Vec<Para> {
    vec![Para {
        level: 0,
        runs: vec![Run::plain(text)],
        bullet: Bullet::None,
    }]
}

fn runs_paragraph(runs: &[Run]) -> Vec<Para> {
    vec![Para {
        level: 0,
        runs: runs.to_vec(),
        bullet: Bullet::None,
    }]
}

pub(super) struct Canvas<'a, 'b> {
    deck: &'a Deck,
    number: usize,
    pub width: i64,
    pub height: i64,
    shapes: String,
    background: Option<u32>,
    next_id: u32,
    rels: Vec<(String, &'static str, String, bool)>,
    findings: Vec<Finding>,
    shared: &'b mut Shared<'a>,
}

impl<'a, 'b> Canvas<'a, 'b> {
    pub(super) fn new(deck: &'a Deck, number: usize, shared: &'b mut Shared<'a>) -> Self {
        Self {
            deck,
            number,
            width: if deck.wide { 12_192_000 } else { 9_144_000 },
            height: 6_858_000,
            shapes: String::new(),
            background: None,
            next_id: 2,
            rels: Vec::new(),
            findings: Vec::new(),
            shared,
        }
    }

    fn id(&mut self) -> u32 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    fn rel(&mut self, kind: &'static str, target: String, external: bool) -> String {
        if let Some((id, ..)) = self
            .rels
            .iter()
            .find(|(_, k, t, _)| *k == kind && *t == target)
        {
            return id.clone();
        }
        let id = format!("rId{}", self.rels.len() + 3);
        self.rels.push((id.clone(), kind, target, external));
        id
    }

    fn content(&self) -> Rect {
        Rect {
            x: MARGIN,
            y: CONTENT_TOP,
            w: self.width - 2 * MARGIN,
            h: self.height - CONTENT_TOP - BOTTOM_RESERVE,
        }
    }

    fn note(&mut self, place: &str, message: impl Into<String>) {
        self.findings.push(Finding::new(
            format!("slide {} {place}", self.number),
            message,
        ));
    }

    fn run_xml(&mut self, run: &Run, size: f64, style: Style<'_>) -> String {
        let properties = |canvas: &mut Self| {
            let mut attrs = format!(r#" lang="en-AU" sz="{}""#, (size * 100.0).round() as i64);
            if style.bold || run.bold {
                attrs.push_str(r#" b="1""#);
            }
            if style.italic || run.italic {
                attrs.push_str(r#" i="1""#);
            }
            if run.strike {
                attrs.push_str(r#" strike="sngStrike""#);
            }
            if run.superscript {
                attrs.push_str(r#" baseline="30000""#);
            } else if run.subscript {
                attrs.push_str(r#" baseline="-25000""#);
            }
            let font = if run.code { "Consolas" } else { style.font };
            let colour = if run.link.is_some() {
                canvas.deck.palette.accent
            } else {
                style.colour
            };
            let link = run
                .link
                .as_ref()
                .filter(|link| {
                    let lower = link.to_ascii_lowercase();
                    lower.starts_with("https://")
                        || lower.starts_with("http://")
                        || lower.starts_with("mailto:")
                })
                .map(|link| {
                    let id = canvas.rel("hyperlink", link.clone(), true);
                    format!(r#"<a:hlinkClick r:id="{id}"/>"#)
                })
                .unwrap_or_default();
            format!(
                r#"<a:rPr{attrs} dirty="0"><a:solidFill><a:srgbClr val="{}"/></a:solidFill><a:latin typeface="{}"/>{link}</a:rPr>"#,
                hex(colour),
                escape(font)
            )
        };
        if run.line_break {
            return format!("<a:br>{}</a:br>", properties(self));
        }
        format!(
            "<a:r>{}<a:t>{}</a:t></a:r>",
            properties(self),
            escape(&run.text)
        )
    }

    fn paragraph_xml(&mut self, para: &Para, size: f64, style: Style<'_>) -> String {
        let margin = i64::from(para.level) * LEVEL_INDENT;
        let (indent, bullet) = match &para.bullet {
            Bullet::None => (
                format!(r#" marL="{margin}" indent="0""#),
                String::from("<a:buNone/>"),
            ),
            Bullet::Dot => (
                format!(
                    r#" marL="{}" indent="-{LEVEL_INDENT}""#,
                    margin + LEVEL_INDENT
                ),
                format!(
                    r#"<a:buClr><a:srgbClr val="{}"/></a:buClr><a:buFont typeface="Arial"/><a:buChar char="{}"/>"#,
                    hex(self.deck.palette.accent),
                    if para.level.is_multiple_of(2) {
                        "&#8226;"
                    } else {
                        "&#8211;"
                    }
                ),
            ),
            Bullet::Number(start) => (
                format!(
                    r#" marL="{}" indent="-{LEVEL_INDENT}""#,
                    margin + LEVEL_INDENT
                ),
                format!(
                    r#"<a:buClr><a:srgbClr val="{}"/></a:buClr><a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod" startAt="{start}"/>"#,
                    hex(self.deck.palette.accent)
                ),
            ),
        };
        let level = if para.level > 0 {
            format!(r#" lvl="{}""#, para.level.min(8))
        } else {
            String::new()
        };
        let mut runs = String::new();
        for run in &para.runs {
            runs.push_str(&self.run_xml(run, size, style));
        }
        let end = format!(
            r#"<a:endParaRPr lang="en-AU" sz="{}" dirty="0"/>"#,
            (size * 100.0).round() as i64
        );
        format!(
            r#"<a:p><a:pPr{indent}{level} algn="{}"><a:spcBef><a:spcPts val="{}"/></a:spcBef>{bullet}</a:pPr>{runs}{end}</a:p>"#,
            style.align,
            (size * 50.0).round() as i64
        )
    }

    fn text(
        &mut self,
        name: &str,
        placeholder: Option<&str>,
        rect: Rect,
        paras: &[Para],
        style: Style<'_>,
        place: &str,
    ) {
        if paras.is_empty() {
            return;
        }
        let (size, overflow) = fit(paras, rect, style);
        if overflow > 1.02 {
            self.note(place, format!(
                "text does not fit even at {}pt: it needs about {:.0}% more height; split it across two slides or cut about {:.0}% of the words",
                style.min,
                (overflow - 1.0) * 100.0,
                (1.0 - 1.0 / overflow) * 100.0
            ));
        }
        let id = self.id();
        let mut body = String::new();
        for para in paras {
            body.push_str(&self.paragraph_xml(para, size, style));
        }
        let (locks, ph) = match placeholder {
            Some(ph) => (
                String::from(r#"<a:spLocks noGrp="1"/>"#),
                format!("<p:ph {ph}/>"),
            ),
            None => (String::new(), String::new()),
        };
        let tx_box = if placeholder.is_none() {
            r#" txBox="1""#
        } else {
            ""
        };
        self.shapes.push_str(&format!(
            r#"<p:sp><p:nvSpPr><p:cNvPr id="{id}" name="{name}"/><p:cNvSpPr{tx_box}>{locks}</p:cNvSpPr><p:nvPr>{ph}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="{}" y="{}"/><a:ext cx="{}" cy="{}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="{}"><a:normAutofit/></a:bodyPr><a:lstStyle/>{body}</p:txBody></p:sp>"#,
            rect.x, rect.y, rect.w, rect.h, style.anchor
        ));
    }

    fn block(&mut self, rect: Rect, fill: u32) {
        let id = self.id();
        self.shapes.push_str(&format!(
            r#"<p:sp><p:nvSpPr><p:cNvPr id="{id}" name="Rectangle {id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="{}" y="{}"/><a:ext cx="{}" cy="{}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="{}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr></p:sp>"#,
            rect.x, rect.y, rect.w, rect.h, hex(fill)
        ));
    }

    fn picture(&mut self, rect: Rect, picture: &Picture) -> Result<()> {
        let (part, image) = match self.shared.by_path.get(&picture.path) {
            Some(found) => found.clone(),
            None => {
                let image = probe(self.shared.assets.load(&picture.path)?, &picture.path)?;
                let part = format!(
                    "ppt/media/image{}.{}",
                    self.shared.media.len() + 1,
                    image.kind.extension()
                );
                self.shared.media.push((part.clone(), image.clone()));
                self.shared
                    .by_path
                    .insert(picture.path.clone(), (part.clone(), image.clone()));
                (part, image)
            }
        };
        if picture.alt.trim().is_empty() {
            self.note(
                "image",
                format!(
                    "{} has no alt text; add alt so screen readers can describe it",
                    picture.path
                ),
            );
        }
        let scale =
            (rect.w as f64 / f64::from(image.width)).min(rect.h as f64 / f64::from(image.height));
        let (w, h) = (
            (f64::from(image.width) * scale) as i64,
            (f64::from(image.height) * scale) as i64,
        );
        if (w as f64 / 9_525.0) > f64::from(image.width) * 1.5 {
            self.note("image", format!(
                "{} is {}×{} pixels and is shown much larger, so it will look soft; use a larger image",
                picture.path, image.width, image.height
            ));
        }
        let target = format!("../media/{}", part.rsplit('/').next().unwrap_or(&part));
        let rel = self.rel("image", target, false);
        let id = self.id();
        self.shapes.push_str(&format!(
            r#"<p:pic><p:nvPicPr><p:cNvPr id="{id}" name="Picture {id}" descr="{}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="{rel}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="{}" y="{}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>"#,
            escape(&picture.alt),
            rect.x + (rect.w - w) / 2,
            rect.y + (rect.h - h) / 2
        ));
        Ok(())
    }

    fn chart(&mut self, rect: Rect, chart: &Chart) -> Result<()> {
        let number = self.shared.charts.len() + 1;
        self.shared.charts.push(ChartPart {
            number,
            xml: chart_space(chart, &self.deck.palette, self.deck.palette.body_font),
            workbook: chart_workbook(chart)?,
        });
        if chart.categories.len() > 12
            && !matches!(
                chart.kind,
                crate::chart::ChartKind::Line
                    | crate::chart::ChartKind::Scatter
                    | crate::chart::ChartKind::Area
            )
        {
            self.note("chart", "has more than 12 categories; consider a line chart or fewer categories so labels stay readable");
        }
        let rel = self.rel("chart", format!("../charts/chart{number}.xml"), false);
        let id = self.id();
        self.shapes.push_str(&format!(
            r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="{id}" name="Chart {id}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="{}" y="{}"/><a:ext cx="{}" cy="{}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="{rel}"/></a:graphicData></a:graphic></p:graphicFrame>"#,
            rect.x, rect.y, rect.w, rect.h
        ));
        Ok(())
    }

    fn table(&mut self, rect: Rect, grid: &Grid) {
        let columns = grid
            .rows
            .iter()
            .map(Vec::len)
            .chain([grid.header.len()])
            .max()
            .unwrap_or(1)
            .max(1);
        let rows = grid.rows.len() + 1;
        if rows > 14 {
            self.note("table", format!("has {rows} rows; more than about 12 is hard to read on a slide, so split it or move the detail to an appendix"));
        }
        let size: f64 = if rows <= 8 {
            14.0
        } else if rows <= 12 {
            12.0
        } else {
            10.0
        };
        let row_height = ((size * 2.2 * EMU_PER_PT) as i64)
            .min(rect.h / rows as i64)
            .max((size * 1.6 * EMU_PER_PT) as i64);
        let col_width = rect.w / columns as i64;
        let palette = self.deck.palette;
        let grid_cols: String = (0..columns)
            .map(|_| format!(r#"<a:gridCol w="{col_width}"/>"#))
            .collect();
        let mut body = String::new();
        let is_number = |runs: &[Run]| {
            let text: String = runs.iter().map(|run| run.text.as_str()).collect();
            let core = text
                .trim()
                .trim_start_matches(['$', '-', '+', '('])
                .replace([',', '%', ')'], "");
            !core.is_empty() && core.parse::<f64>().is_ok()
        };
        let numeric_columns: Vec<bool> = (0..columns)
            .map(|column| {
                let cells: Vec<&Vec<Run>> = grid
                    .rows
                    .iter()
                    .filter_map(|row| row.get(column))
                    .filter(|cell| !cell.is_empty())
                    .collect();
                !cells.is_empty() && cells.iter().all(|cell| is_number(cell))
            })
            .collect();
        let all: Vec<(bool, &Vec<Vec<Run>>)> = std::iter::once((true, &grid.header))
            .chain(grid.rows.iter().map(|row| (false, row)))
            .collect();
        for (index, (header, cells)) in all.into_iter().enumerate() {
            body.push_str(&format!(r#"<a:tr h="{row_height}">"#));
            for column in 0..columns {
                let runs = cells.get(column).cloned().unwrap_or_default();
                let numeric = numeric_columns.get(column).copied().unwrap_or(false);
                let style = Style {
                    size,
                    min: size,
                    bold: header,
                    italic: false,
                    colour: if header { 0xFFFFFF } else { palette.text },
                    font: palette.body_font,
                    align: if numeric { "r" } else { "l" },
                    anchor: "ctr",
                };
                let para = self.paragraph_xml(
                    &Para {
                        level: 0,
                        runs,
                        bullet: Bullet::None,
                    },
                    size,
                    style,
                );
                let fill = if header {
                    palette.primary
                } else if index % 2 == 0 {
                    palette.light
                } else {
                    0xFFFFFF
                };
                body.push_str(&format!(
                    r#"<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>{para}</a:txBody><a:tcPr marL="91440" marR="91440" marT="45720" marB="45720" anchor="ctr"><a:lnL w="0"><a:noFill/></a:lnL><a:lnR w="0"><a:noFill/></a:lnR><a:lnT w="0"><a:noFill/></a:lnT><a:lnB w="6350"><a:solidFill><a:srgbClr val="D9D9D9"/></a:solidFill></a:lnB><a:solidFill><a:srgbClr val="{}"/></a:solidFill></a:tcPr></a:tc>"#,
                    hex(fill)
                ));
            }
            body.push_str("</a:tr>");
        }
        let id = self.id();
        self.shapes.push_str(&format!(
            r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="{id}" name="Table {id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="{}" y="{}"/><a:ext cx="{}" cy="{}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>{grid_cols}</a:tblGrid>{body}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>"#,
            rect.x, rect.y, col_width * columns as i64, row_height * rows as i64
        ));
    }

    fn panel(&mut self, rect: Rect, panel: &Panel, place: &str) -> Result<()> {
        match panel {
            Panel::Text(paras) => {
                let style = self.body_style(18.0);
                self.text("Text", None, rect, paras, style, place);
            }
            Panel::Picture(picture) => self.picture(rect, picture)?,
            Panel::Chart(chart) => self.chart(rect, chart)?,
            Panel::Table(grid) => self.table(rect, grid),
        }
        Ok(())
    }

    fn body_style(&self, size: f64) -> Style<'a> {
        Style {
            size,
            min: 14.0,
            bold: false,
            italic: false,
            colour: self.deck.palette.text,
            font: self.deck.palette.body_font,
            align: "l",
            anchor: "t",
        }
    }

    fn title_style(&self, size: f64) -> Style<'a> {
        Style {
            size,
            min: 24.0,
            bold: true,
            italic: false,
            colour: self.deck.palette.primary,
            font: self.deck.palette.heading_font,
            align: "l",
            anchor: "b",
        }
    }

    fn slide_title(&mut self, slide: &Slide) {
        if let Some(title) = &slide.title {
            let rect = Rect {
                x: MARGIN,
                y: TITLE_TOP,
                w: self.width - 2 * MARGIN,
                h: TITLE_HEIGHT,
            };
            let style = self.title_style(30.0);
            self.text(
                "Title 1",
                Some(r#"type="title""#),
                rect,
                &runs_paragraph(title),
                style,
                "title",
            );
            let accent = self.deck.palette.accent;
            self.block(
                Rect {
                    x: MARGIN,
                    y: TITLE_TOP + TITLE_HEIGHT + 45_720,
                    w: INCH,
                    h: 45_720,
                },
                accent,
            );
        }
    }

    fn footer(&mut self) {
        let muted = self.deck.palette.muted;
        let top = self.height - 457_200;
        if let Some(footer) = self.deck.footer.clone() {
            let style = Style {
                size: 10.0,
                min: 10.0,
                bold: false,
                italic: false,
                colour: muted,
                font: self.deck.palette.body_font,
                align: "l",
                anchor: "ctr",
            };
            self.text(
                "Footer",
                None,
                Rect {
                    x: MARGIN,
                    y: top,
                    w: self.width / 2,
                    h: 274_320,
                },
                &plain(&footer),
                style,
                "footer",
            );
        }
        if self.deck.numbers {
            let id = self.id();
            self.shapes.push_str(&format!(
                r#"<p:sp><p:nvSpPr><p:cNvPr id="{id}" name="Slide Number"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="{}" y="{top}"/><a:ext cx="{}" cy="274320"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="r"/><a:fld id="{SLIDE_NUMBER_FIELD}" type="slidenum"><a:rPr lang="en-AU" sz="1000"><a:solidFill><a:srgbClr val="{}"/></a:solidFill></a:rPr><a:t>{}</a:t></a:fld></a:p></p:txBody></p:sp>"#,
                self.width - MARGIN - INCH,
                INCH,
                hex(muted),
                self.number
            ));
        }
    }

    fn kpis(&mut self, rect: Rect, kpis: &[Kpi]) {
        if kpis.is_empty() {
            return;
        }
        if kpis.len() > 4 {
            self.note(
                "kpis",
                "shows more than four figures; four or fewer read better on one slide",
            );
        }
        let count = kpis.len() as i64;
        let card_w = (rect.w - GUTTER * (count - 1)) / count;
        let card_h = (rect.h * 2 / 3).min(2 * INCH);
        let top = rect.y + (rect.h - card_h) / 3;
        let palette = self.deck.palette;
        for (index, kpi) in kpis.iter().enumerate() {
            let x = rect.x + index as i64 * (card_w + GUTTER);
            self.block(
                Rect {
                    x,
                    y: top,
                    w: card_w,
                    h: card_h,
                },
                palette.light,
            );
            self.block(
                Rect {
                    x,
                    y: top,
                    w: card_w,
                    h: 54_864,
                },
                palette.accent,
            );
            let inner = Rect {
                x: x + 182_880,
                y: top + 228_600,
                w: card_w - 365_760,
                h: INCH * 3 / 4,
            };
            let value = Style {
                size: 36.0,
                min: 20.0,
                bold: true,
                italic: false,
                colour: palette.primary,
                font: palette.body_font,
                align: "l",
                anchor: "t",
            };
            self.text("Value", None, inner, &plain(&kpi.value), value, "kpis");
            let label = Style {
                size: 14.0,
                min: 11.0,
                bold: false,
                italic: false,
                colour: palette.muted,
                font: palette.body_font,
                align: "l",
                anchor: "t",
            };
            self.text(
                "Label",
                None,
                Rect {
                    y: inner.y + inner.h,
                    h: INCH / 2,
                    ..inner
                },
                &plain(&kpi.label),
                label,
                "kpis",
            );
            if let Some(delta) = &kpi.delta {
                let colour = if delta.trim_start().starts_with(['-', '\u{2212}']) {
                    0xC00000
                } else {
                    0x2E7D32
                };
                let style = Style {
                    colour,
                    bold: true,
                    ..label
                };
                self.text(
                    "Change",
                    None,
                    Rect {
                        y: inner.y + inner.h + INCH / 2,
                        h: INCH / 2,
                        ..inner
                    },
                    &plain(delta),
                    style,
                    "kpis",
                );
            }
        }
    }

    fn hero(&mut self, slide: &Slide, centred: bool) {
        let palette = self.deck.palette;
        self.block(
            Rect {
                x: 0,
                y: 0,
                w: 164_592,
                h: self.height,
            },
            palette.primary,
        );
        let align = if centred { "ctr" } else { "l" };
        let title_rect = Rect {
            x: MARGIN + 365_760,
            y: self.height * 30 / 100,
            w: self.width - 2 * MARGIN - 731_520,
            h: INCH * 3 / 2,
        };
        if let Some(title) = &slide.title {
            let style = Style {
                align,
                ..self.title_style(44.0)
            };
            self.text(
                "Title 1",
                Some(r#"type="ctrTitle""#),
                title_rect,
                &runs_paragraph(title),
                style,
                "title",
            );
        }
        let line_x = if centred {
            (self.width - INCH * 3 / 2) / 2
        } else {
            title_rect.x
        };
        self.block(
            Rect {
                x: line_x,
                y: title_rect.y + title_rect.h + 91_440,
                w: INCH * 3 / 2,
                h: 54_864,
            },
            palette.accent,
        );
        if let Some(subtitle) = &slide.subtitle {
            let style = Style {
                size: 20.0,
                min: 14.0,
                bold: false,
                italic: false,
                colour: palette.muted,
                font: palette.body_font,
                align,
                anchor: "t",
            };
            self.text(
                "Subtitle 2",
                Some(r#"type="subTitle" idx="1""#),
                Rect {
                    y: title_rect.y + title_rect.h + 274_320,
                    h: INCH,
                    ..title_rect
                },
                &runs_paragraph(subtitle),
                style,
                "subtitle",
            );
        }
    }

    fn halves(&self) -> (Rect, Rect) {
        let area = self.content();
        let half = (area.w - GUTTER) / 2;
        (
            Rect { w: half, ..area },
            Rect {
                x: area.x + half + GUTTER,
                w: half,
                ..area
            },
        )
    }

    pub(super) fn render(mut self, slide: &Slide) -> Result<SlideOut> {
        let palette = self.deck.palette;
        let area = self.content();
        let layout = match slide.layout {
            Layout::Title | Layout::Closing => 0,
            Layout::Content | Layout::Agenda => 1,
            Layout::Section => 2,
            Layout::TwoColumn | Layout::Comparison => 3,
            Layout::ImageLeft
            | Layout::ImageRight
            | Layout::Chart
            | Layout::Table
            | Layout::Kpis => 4,
            Layout::FullImage | Layout::Quote | Layout::Blank => 5,
        };
        match slide.layout {
            Layout::Title => self.hero(slide, false),
            Layout::Closing => self.hero(slide, true),
            Layout::Section => {
                self.background = Some(palette.primary);
                if let Some(title) = &slide.title {
                    let style = Style {
                        colour: 0xFFFFFF,
                        anchor: "b",
                        ..self.title_style(40.0)
                    };
                    self.text(
                        "Title 1",
                        Some(r#"type="title""#),
                        Rect {
                            x: MARGIN + 182_880,
                            y: self.height / 3,
                            w: self.width - 2 * MARGIN,
                            h: INCH * 3 / 2,
                        },
                        &runs_paragraph(title),
                        style,
                        "title",
                    );
                }
                if let Some(subtitle) = &slide.subtitle {
                    let style = Style {
                        size: 20.0,
                        min: 14.0,
                        bold: false,
                        italic: false,
                        colour: palette.light,
                        font: palette.body_font,
                        align: "l",
                        anchor: "t",
                    };
                    self.text(
                        "Subtitle",
                        None,
                        Rect {
                            x: MARGIN + 182_880,
                            y: self.height / 3 + INCH * 3 / 2 + 182_880,
                            w: self.width - 2 * MARGIN,
                            h: INCH,
                        },
                        &runs_paragraph(subtitle),
                        style,
                        "subtitle",
                    );
                }
            }
            Layout::Content | Layout::Blank => {
                self.slide_title(slide);
                let style = self.body_style(20.0);
                self.text(
                    "Content Placeholder 2",
                    Some(r#"idx="1""#),
                    area,
                    &slide.body,
                    style,
                    "body",
                );
            }
            Layout::Agenda => {
                self.slide_title(slide);
                let mut paras: Vec<Para> = slide
                    .items
                    .iter()
                    .enumerate()
                    .map(|(index, item)| Para {
                        level: 0,
                        runs: vec![Run::plain(item)],
                        bullet: Bullet::Number(u32::try_from(index + 1).unwrap_or(1)),
                    })
                    .collect();
                paras.extend(slide.body.iter().cloned());
                let style = self.body_style(24.0);
                self.text(
                    "Content Placeholder 2",
                    Some(r#"idx="1""#),
                    area,
                    &paras,
                    style,
                    "agenda",
                );
            }
            Layout::TwoColumn | Layout::Comparison => {
                self.slide_title(slide);
                let (mut left, mut right) = self.halves();
                if slide.layout == Layout::Comparison {
                    for (rect, heading) in [
                        (&mut left, &slide.left_title),
                        (&mut right, &slide.right_title),
                    ] {
                        if let Some(heading) = heading {
                            self.block(
                                Rect {
                                    h: INCH * 3 / 5,
                                    ..*rect
                                },
                                palette.light,
                            );
                            let style = Style {
                                size: 20.0,
                                min: 14.0,
                                bold: true,
                                italic: false,
                                colour: palette.primary,
                                font: palette.heading_font,
                                align: "l",
                                anchor: "ctr",
                            };
                            self.text(
                                "Heading",
                                None,
                                Rect {
                                    x: rect.x + 137_160,
                                    w: rect.w - 274_320,
                                    h: INCH * 3 / 5,
                                    ..*rect
                                },
                                &plain(heading),
                                style,
                                "column heading",
                            );
                            *rect = Rect {
                                y: rect.y + INCH * 4 / 5,
                                h: rect.h - INCH * 4 / 5,
                                ..*rect
                            };
                        }
                    }
                }
                if let Some(panel) = &slide.left {
                    self.panel(left, panel, "left column")?;
                }
                if let Some(panel) = &slide.right {
                    self.panel(right, panel, "right column")?;
                }
            }
            Layout::ImageLeft | Layout::ImageRight => {
                self.slide_title(slide);
                let (left, right) = self.halves();
                let (image_rect, text_rect) = if slide.layout == Layout::ImageLeft {
                    (left, right)
                } else {
                    (right, left)
                };
                if let Some(picture) = &slide.picture {
                    self.picture(image_rect, picture)?;
                }
                let style = self.body_style(20.0);
                self.text("Text", None, text_rect, &slide.body, style, "body");
            }
            Layout::FullImage => {
                self.background = Some(0x111111);
                if let Some(picture) = &slide.picture {
                    self.picture(
                        Rect {
                            x: 0,
                            y: 0,
                            w: self.width,
                            h: self.height,
                        },
                        picture,
                    )?;
                }
                if let Some(title) = &slide.title {
                    let band = Rect {
                        x: 0,
                        y: self.height - INCH * 5 / 4,
                        w: self.width,
                        h: INCH * 5 / 4,
                    };
                    self.block(band, 0x1A1A1A);
                    let style = Style {
                        colour: 0xFFFFFF,
                        anchor: "ctr",
                        ..self.title_style(32.0)
                    };
                    self.text(
                        "Title 1",
                        Some(r#"type="title""#),
                        Rect {
                            x: MARGIN,
                            w: self.width - 2 * MARGIN,
                            ..band
                        },
                        &runs_paragraph(title),
                        style,
                        "title",
                    );
                }
            }
            Layout::Chart => {
                self.slide_title(slide);
                let (chart_rect, note_rect) = if slide.body.is_empty() {
                    (area, None)
                } else {
                    let chart_w = area.w * 68 / 100;
                    (
                        Rect { w: chart_w, ..area },
                        Some(Rect {
                            x: area.x + chart_w + GUTTER,
                            w: area.w - chart_w - GUTTER,
                            ..area
                        }),
                    )
                };
                match &slide.chart {
                    Some(chart) => self.chart(chart_rect, chart)?,
                    None => self.note("chart", "uses the chart layout but has no chart"),
                }
                if let Some(rect) = note_rect {
                    let style = Style {
                        colour: palette.primary,
                        ..self.body_style(20.0)
                    };
                    self.text("Takeaway", None, rect, &slide.body, style, "takeaway");
                }
            }
            Layout::Table => {
                self.slide_title(slide);
                let mut rect = area;
                if !slide.body.is_empty() {
                    let style = self.body_style(16.0);
                    self.text(
                        "Text",
                        None,
                        Rect {
                            h: INCH * 3 / 4,
                            ..area
                        },
                        &slide.body,
                        style,
                        "body",
                    );
                    rect = Rect {
                        y: area.y + INCH * 7 / 8,
                        h: area.h - INCH * 7 / 8,
                        ..area
                    };
                }
                match &slide.table {
                    Some(grid) => self.table(rect, grid),
                    None => self.note("table", "uses the table layout but has no table"),
                }
            }
            Layout::Kpis => {
                self.slide_title(slide);
                let kpis = slide.kpis.clone();
                self.kpis(area, &kpis);
            }
            Layout::Quote => {
                let quote = slide
                    .quote
                    .clone()
                    .or_else(|| {
                        slide
                            .title
                            .as_ref()
                            .map(|runs| runs.iter().map(|run| run.text.as_str()).collect())
                    })
                    .unwrap_or_default();
                let style = Style {
                    size: 32.0,
                    min: 20.0,
                    bold: false,
                    italic: true,
                    colour: palette.primary,
                    font: palette.heading_font,
                    align: "ctr",
                    anchor: "ctr",
                };
                let rect = Rect {
                    x: INCH,
                    y: self.height / 5,
                    w: self.width - 2 * INCH,
                    h: self.height * 2 / 5,
                };
                self.text(
                    "Quote",
                    None,
                    rect,
                    &plain(&format!("\u{201C}{quote}\u{201D}")),
                    style,
                    "quote",
                );
                if let Some(who) = &slide.attribution {
                    let style = Style {
                        size: 18.0,
                        min: 14.0,
                        bold: false,
                        italic: false,
                        colour: palette.muted,
                        font: palette.body_font,
                        align: "ctr",
                        anchor: "t",
                    };
                    self.text(
                        "Attribution",
                        None,
                        Rect {
                            y: rect.y + rect.h + 182_880,
                            h: INCH / 2,
                            ..rect
                        },
                        &plain(&format!("\u{2014} {who}")),
                        style,
                        "attribution",
                    );
                }
            }
        }
        if !matches!(
            slide.layout,
            Layout::Title | Layout::Section | Layout::Closing | Layout::FullImage
        ) {
            self.footer();
        }
        if self.shapes.is_empty() {
            self.note("", "is empty");
        }
        let background = self
            .background
            .map(|colour| format!(r#"<p:bg><p:bgPr><a:solidFill><a:srgbClr val="{}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>"#, hex(colour)))
            .unwrap_or_default();
        let xml = format!(
            r#"{HEAD}<p:sld {NS}><p:cSld>{background}<p:spTree>{GROUP}{}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>"#,
            self.shapes
        );
        Ok(SlideOut {
            xml,
            rels: self.rels,
            layout,
            findings: self.findings,
        })
    }
}

pub(super) fn check_size(width: i64, height: i64) -> Result<()> {
    if width <= 0 || height <= 0 {
        return Err(invalid("the slide size is not valid"));
    }
    Ok(())
}
