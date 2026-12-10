use std::collections::HashMap;

use crate::assets::{Assets, Image, probe};
use crate::chart::Chart;
use crate::chart::ooxml::{chart_space, chart_workbook};
use crate::error::Result;
use crate::flow::{Align, Block, Column, Kpi, ListItem, ParaStyle, Run, TableLook, Tone, Width};
use crate::write::Finding;
use crate::write::invalid;
use crate::write::theme::Palette;
use crate::xml::escape;

use super::styles::CODE_FONT;

pub(super) const TWIPS_PER_MM: f64 = 56.692_913;
const EMU_PER_MM: f64 = 36_000.0;
const EMU_PER_PIXEL: f64 = 9_525.0;
const CHART_HEIGHT_RATIO: f64 = 0.56;

pub(super) struct Relationship {
    pub id: String,
    pub kind: &'static str,
    pub target: String,
    pub external: bool,
}

pub(super) struct ChartPart {
    pub number: usize,
    pub xml: String,
    pub workbook: Vec<u8>,
}

pub(super) struct Body<'a> {
    pub palette: &'a Palette,
    pub assets: &'a dyn Assets,
    pub text_width_twips: u32,
    pub relationships: Vec<Relationship>,
    pub media: Vec<(String, Image)>,
    pub charts: Vec<ChartPart>,
    pub lists: Vec<(u32, bool, u32)>,
    pub footnote_ids: HashMap<String, u32>,
    pub bookmarks: Vec<(u8, String, String)>,
    pub findings: Vec<Finding>,
    pub next_drawing: u32,
    pub next_bookmark: u32,
    pub tables: usize,
    pub figures: usize,
    pub last_heading: u8,
    pub image_cache: HashMap<String, (String, Image)>,
    pub bases: Bases,
}

#[derive(Debug, Clone, Default)]
pub(super) struct Bases {
    pub relationship_prefix: String,
    pub relationship: usize,
    pub list: u32,
    pub media: usize,
    pub chart: usize,
}

fn hex(colour: u32) -> String {
    format!("{colour:06X}")
}

pub(super) fn clean(text: &str) -> String {
    text.chars()
        .filter(|ch| !ch.is_control() || matches!(ch, '\t' | '\n'))
        .collect()
}

fn text_runs(text: &str, properties: &str) -> String {
    let mut out = String::new();
    for (index, line) in clean(text).split('\n').enumerate() {
        if index > 0 {
            out.push_str(&format!("<w:r>{properties}<w:br/></w:r>"));
        }
        for (part, piece) in line.split('\t').enumerate() {
            if part > 0 {
                out.push_str(&format!("<w:r>{properties}<w:tab/></w:r>"));
            }
            if !piece.is_empty() {
                out.push_str(&format!(
                    r#"<w:r>{properties}<w:t xml:space="preserve">{}</w:t></w:r>"#,
                    escape(piece)
                ));
            }
        }
    }
    out
}

fn run_properties(run: &Run, extra: &str) -> String {
    let mut inner = String::new();
    if run.link.is_some() {
        inner.push_str(r#"<w:rStyle w:val="Hyperlink"/>"#);
    }
    if run.code {
        inner.push_str(&format!(
            r#"<w:rFonts w:ascii="{CODE_FONT}" w:hAnsi="{CODE_FONT}" w:cs="{CODE_FONT}"/>"#
        ));
    }
    if run.bold {
        inner.push_str("<w:b/><w:bCs/>");
    }
    if run.italic {
        inner.push_str("<w:i/><w:iCs/>");
    }
    if run.strike {
        inner.push_str("<w:strike/>");
    }
    inner.push_str(extra);
    if run.code {
        inner.push_str(r#"<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>"#);
    }
    if run.superscript {
        inner.push_str(r#"<w:vertAlign w:val="superscript"/>"#);
    } else if run.subscript {
        inner.push_str(r#"<w:vertAlign w:val="subscript"/>"#);
    }
    if inner.is_empty() {
        String::new()
    } else {
        format!("<w:rPr>{inner}</w:rPr>")
    }
}

fn safe_link(link: &str) -> Option<String> {
    let trimmed = link.trim();
    let lower = trimmed.to_ascii_lowercase();
    (lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:"))
        .then(|| trimmed.to_string())
}

impl Body<'_> {
    fn relationship(&mut self, kind: &'static str, target: String, external: bool) -> String {
        if let Some(existing) = self
            .relationships
            .iter()
            .find(|rel| rel.kind == kind && rel.target == target)
        {
            return existing.id.clone();
        }
        let id = format!(
            "{}{}",
            self.bases.relationship_prefix,
            self.bases.relationship + self.relationships.len()
        );
        self.relationships.push(Relationship {
            id: id.clone(),
            kind,
            target,
            external,
        });
        id
    }

    pub(super) fn runs(&mut self, runs: &[Run], extra: &str) -> Result<String> {
        let mut out = String::new();
        for run in runs {
            if run.line_break {
                out.push_str("<w:r><w:br/></w:r>");
                continue;
            }
            if let Some(label) = &run.footnote {
                match self.footnote_ids.get(label) {
                    Some(id) => out.push_str(&format!(
                        r#"<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="{id}"/></w:r>"#
                    )),
                    None => self.findings.push(Finding::new(
                        format!("footnote [^{label}]"),
                        "is referenced but never defined, so it was left out; add a definition such as [^label]: text",
                    )),
                }
                continue;
            }
            if let Some(start) = run.text.find("[^")
                && let Some(length) = run.text[start..].find(']')
            {
                self.findings.push(Finding::new(
                    format!("footnote {}", &run.text[start..start + length + 1]),
                    "is referenced but never defined, so it shows as plain text; add a definition such as [^label]: text",
                ));
            }
            let properties = run_properties(run, extra);
            let body = text_runs(&run.text, &properties);
            match &run.link {
                Some(link) if link.starts_with('#') => {
                    out.push_str(&format!(
                        r#"<w:hyperlink w:anchor="{}">{body}</w:hyperlink>"#,
                        escape(link.trim_start_matches('#'))
                    ));
                }
                Some(link) => {
                    let target = safe_link(link).ok_or_else(|| {
                        invalid(format!(
                            "link \"{link}\": links must start with https://, http://, mailto: or #"
                        ))
                    })?;
                    let id = self.relationship("hyperlink", target, true);
                    out.push_str(&format!(
                        r#"<w:hyperlink r:id="{id}" w:history="1">{body}</w:hyperlink>"#
                    ));
                }
                None => out.push_str(&body),
            }
        }
        Ok(out)
    }

    fn paragraph(
        &mut self,
        style: Option<&str>,
        properties: &str,
        runs: &[Run],
        extra: &str,
    ) -> Result<String> {
        let style = style
            .map(|id| format!(r#"<w:pStyle w:val="{id}"/>"#))
            .unwrap_or_default();
        let content = self.runs(runs, extra)?;
        Ok(format!(
            "<w:p><w:pPr>{style}{properties}</w:pPr>{content}</w:p>"
        ))
    }

    fn list(
        &mut self,
        ordered: bool,
        start: u32,
        items: &[ListItem],
        level: u32,
        num: Option<u32>,
    ) -> Result<String> {
        let num = num.unwrap_or_else(|| {
            let id = self.bases.list + u32::try_from(self.lists.len()).unwrap_or(0) + 1;
            self.lists.push((id, ordered, start));
            id
        });
        let mut out = String::new();
        for item in items {
            let mut runs = item.runs.clone();
            if let Some(done) = item.checked {
                runs.insert(0, Run::plain(if done { "\u{2612} " } else { "\u{2610} " }));
            }
            out.push_str(&self.paragraph(
                Some("ListParagraph"),
                &format!(
                    r#"<w:numPr><w:ilvl w:val="{}"/><w:numId w:val="{num}"/></w:numPr>"#,
                    level.min(8)
                ),
                &runs,
                "",
            )?);
            for child in &item.children {
                match child {
                    Block::List {
                        ordered: nested_ordered,
                        start: nested_start,
                        items: nested,
                    } => {
                        let nested_num = (*nested_ordered == ordered).then_some(num);
                        out.push_str(&self.list(
                            *nested_ordered,
                            *nested_start,
                            nested,
                            level + 1,
                            nested_num,
                        )?);
                    }
                    other => out.push_str(&self.block(other)?),
                }
            }
        }
        Ok(out)
    }

    fn column_widths(
        &self,
        columns: usize,
        given: &[Option<f64>],
        rows: &[Vec<Vec<Run>>],
        headers: &[Column],
    ) -> Vec<u32> {
        let total = f64::from(self.text_width_twips);
        let weights: Vec<f64> = (0..columns)
            .map(|index| {
                if let Some(Some(weight)) = given.get(index) {
                    return *weight;
                }
                let header_len = headers
                    .get(index)
                    .map(|column| {
                        column
                            .header
                            .iter()
                            .map(|run| run.text.chars().count())
                            .sum::<usize>()
                    })
                    .unwrap_or(0);
                let longest = rows
                    .iter()
                    .filter_map(|row| row.get(index))
                    .map(|cell| {
                        cell.iter()
                            .map(|run| run.text.chars().count())
                            .sum::<usize>()
                    })
                    .max()
                    .unwrap_or(0);
                (header_len.max(longest).clamp(4, 40)) as f64
            })
            .collect();
        let sum: f64 = weights.iter().sum::<f64>().max(1.0);
        weights
            .iter()
            .map(|weight| ((weight / sum).max(0.06) * total) as u32)
            .collect()
    }

    fn table(
        &mut self,
        columns: &[Column],
        has_header: bool,
        rows: &[Vec<Vec<Run>>],
        caption: Option<&str>,
        look: TableLook,
    ) -> Result<String> {
        let count = rows
            .iter()
            .map(Vec::len)
            .max()
            .unwrap_or(0)
            .max(columns.len())
            .max(1);
        if rows.iter().any(|row| row.len() != count) {
            self.findings.push(Finding::new(
                format!("table {}", self.tables + 1),
                "rows have different numbers of cells; short rows were padded with empty cells",
            ));
        }
        self.tables += 1;
        let given: Vec<Option<f64>> = columns.iter().map(|column| column.width).collect();
        let widths = self.column_widths(count, &given, rows, columns);
        let grid: String = widths
            .iter()
            .map(|width| format!(r#"<w:gridCol w:w="{width}"/>"#))
            .collect();
        let line = "BFBFBF";
        let borders = match look {
            TableLook::Grid => format!(
                r#"<w:tblBorders><w:top w:val="single" w:sz="4" w:color="{line}"/><w:left w:val="single" w:sz="4" w:color="{line}"/><w:bottom w:val="single" w:sz="4" w:color="{line}"/><w:right w:val="single" w:sz="4" w:color="{line}"/><w:insideH w:val="single" w:sz="4" w:color="{line}"/><w:insideV w:val="single" w:sz="4" w:color="{line}"/></w:tblBorders>"#
            ),
            TableLook::Striped => format!(
                r#"<w:tblBorders><w:bottom w:val="single" w:sz="8" w:color="{}"/><w:insideH w:val="single" w:sz="2" w:color="E7E6E6"/></w:tblBorders>"#,
                hex(self.palette.primary)
            ),
            TableLook::Minimal => String::from(
                r#"<w:tblBorders><w:insideH w:val="single" w:sz="2" w:color="E7E6E6"/></w:tblBorders>"#,
            ),
        };
        let mut out = format!(
            r#"<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/>{borders}<w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="57" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="57" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr><w:tblGrid>{grid}</w:tblGrid>"#
        );
        let align_of = |index: usize| -> &'static str {
            match columns.get(index).and_then(|column| column.align) {
                Some(Align::Right) => "right",
                Some(Align::Centre) => "center",
                Some(Align::Justify) => "both",
                _ => "left",
            }
        };
        if has_header {
            let fill = match look {
                TableLook::Minimal => String::new(),
                _ => format!(
                    r#"<w:shd w:val="clear" w:color="auto" w:fill="{}"/>"#,
                    hex(self.palette.primary)
                ),
            };
            let colour = match look {
                TableLook::Minimal => hex(self.palette.primary),
                _ => String::from("FFFFFF"),
            };
            let border = match look {
                TableLook::Minimal => format!(
                    r#"<w:tcBorders><w:bottom w:val="single" w:sz="8" w:color="{}"/></w:tcBorders>"#,
                    hex(self.palette.primary)
                ),
                _ => String::new(),
            };
            out.push_str(r#"<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>"#);
            for (index, width) in widths.iter().enumerate() {
                let runs = columns
                    .get(index)
                    .map(|column| column.header.clone())
                    .unwrap_or_default();
                let content = self.runs(
                    &runs,
                    &format!(r#"<w:b/><w:bCs/><w:color w:val="{colour}"/>"#),
                )?;
                out.push_str(&format!(
                    r#"<w:tc><w:tcPr><w:tcW w:w="{}" w:type="dxa"/>{border}{fill}<w:vAlign w:val="bottom"/></w:tcPr><w:p><w:pPr><w:spacing w:before="0" w:after="0"/><w:jc w:val="{}"/></w:pPr>{content}</w:p></w:tc>"#,
                    width,
                    align_of(index)
                ));
            }
            out.push_str("</w:tr>");
        }
        for (row_index, row) in rows.iter().enumerate() {
            let stripe = look == TableLook::Striped && row_index % 2 == 1;
            out.push_str(r#"<w:tr><w:trPr><w:cantSplit/></w:trPr>"#);
            for (index, width) in widths.iter().enumerate() {
                let runs = row.get(index).cloned().unwrap_or_default();
                let content = self.runs(&runs, "")?;
                let shade = if stripe {
                    format!(
                        r#"<w:shd w:val="clear" w:color="auto" w:fill="{}"/>"#,
                        hex(self.palette.light)
                    )
                } else {
                    String::new()
                };
                out.push_str(&format!(
                    r#"<w:tc><w:tcPr><w:tcW w:w="{}" w:type="dxa"/>{shade}<w:vAlign w:val="top"/></w:tcPr><w:p><w:pPr><w:spacing w:before="0" w:after="0"/><w:jc w:val="{}"/></w:pPr>{content}</w:p></w:tc>"#,
                    width,
                    align_of(index)
                ));
            }
            out.push_str("</w:tr>");
        }
        out.push_str("</w:tbl>");
        if let Some(caption) = caption {
            out.push_str(&self.paragraph(
                Some("Caption"),
                "",
                &[Run::plain(format!("Table {}. {caption}", self.tables))],
                "",
            )?);
        } else {
            out.push_str(r#"<w:p><w:pPr><w:spacing w:after="120"/></w:pPr></w:p>"#);
        }
        Ok(out)
    }

    fn extent(&self, natural: (f64, f64), width: Option<Width>) -> (u64, u64) {
        let max_emu = f64::from(self.text_width_twips) / TWIPS_PER_MM * EMU_PER_MM;
        let (natural_w, natural_h) = natural;
        let wanted = match width {
            Some(Width::Percent(percent)) => max_emu * percent / 100.0,
            Some(Width::Millimetres(millimetres)) => millimetres * EMU_PER_MM,
            None => natural_w,
        }
        .min(max_emu)
        .max(EMU_PER_MM * 5.0);
        let scale = wanted / natural_w.max(1.0);
        (wanted as u64, (natural_h * scale) as u64)
    }

    fn drawing(
        &mut self,
        inner_uri: &str,
        inner: &str,
        size: (u64, u64),
        alt: &str,
        name: &str,
    ) -> String {
        self.next_drawing += 1;
        let id = self.next_drawing;
        let (cx, cy) = size;
        format!(
            r#"<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="{cx}" cy="{cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="{id}" name="{} {id}" descr="{}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="{inner_uri}">{inner}</a:graphicData></a:graphic></wp:inline></w:drawing>"#,
            escape(name),
            escape(alt)
        )
    }

    fn caption(&mut self, caption: Option<&str>) -> Result<String> {
        match caption {
            Some(text) => {
                self.figures += 1;
                self.paragraph(
                    Some("Caption"),
                    r#"<w:jc w:val="center"/>"#,
                    &[Run::plain(format!("Figure {}. {text}", self.figures))],
                    "",
                )
            }
            None => Ok(String::new()),
        }
    }

    fn image(
        &mut self,
        path: &str,
        alt: &str,
        width: Option<Width>,
        caption: Option<&str>,
        align: Align,
    ) -> Result<String> {
        let (id, image) = match self.image_cache.get(path) {
            Some(found) => found.clone(),
            None => {
                let image = probe(self.assets.load(path)?, path)?;
                let number = self.bases.media + self.media.len() + 1;
                let part = format!("media/image{number}.{}", image.kind.extension());
                let id = self.relationship("image", part.clone(), false);
                self.media.push((format!("word/{part}"), image.clone()));
                self.image_cache
                    .insert(path.to_string(), (id.clone(), image.clone()));
                (id, image)
            }
        };
        if alt.trim().is_empty() {
            self.findings.push(Finding::new(
                path,
                "has no alt text; add alt so screen readers can describe it",
            ));
        }
        let natural = (
            f64::from(image.width) * EMU_PER_PIXEL,
            f64::from(image.height) * EMU_PER_PIXEL,
        );
        let size = self.extent(natural, width);
        let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
        let picture = format!(
            r#"<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="0" name="{}" descr="{}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="{id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{}" cy="{}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>"#,
            escape(name),
            escape(alt),
            size.0,
            size.1
        );
        let drawing = self.drawing(
            "http://schemas.openxmlformats.org/drawingml/2006/picture",
            &picture,
            size,
            alt,
            "Picture",
        );
        let justify = match align {
            Align::Left => "left",
            Align::Right => "right",
            _ => "center",
        };
        let mut out = format!(
            r#"<w:p><w:pPr><w:keepNext/><w:spacing w:after="60"/><w:jc w:val="{justify}"/></w:pPr><w:r>{drawing}</w:r></w:p>"#
        );
        out.push_str(&self.caption(caption)?);
        Ok(out)
    }

    fn chart(
        &mut self,
        chart: &Chart,
        caption: Option<&str>,
        width: Option<Width>,
    ) -> Result<String> {
        let number = self.bases.chart + self.charts.len() + 1;
        let id = self.relationship("chart", format!("charts/chart{number}.xml"), false);
        self.charts.push(ChartPart {
            number,
            xml: chart_space(chart, self.palette, self.palette.body_font),
            workbook: chart_workbook(chart)?,
        });
        let max_emu = f64::from(self.text_width_twips) / TWIPS_PER_MM * EMU_PER_MM;
        let size = self.extent((max_emu, max_emu * CHART_HEIGHT_RATIO), width);
        let alt = chart.title.clone().unwrap_or_else(|| String::from("Chart"));
        let inner = format!(
            r#"<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="{id}"/>"#
        );
        let drawing = self.drawing(
            "http://schemas.openxmlformats.org/drawingml/2006/chart",
            &inner,
            size,
            &alt,
            "Chart",
        );
        let mut out = format!(
            r#"<w:p><w:pPr><w:keepNext/><w:spacing w:after="60"/><w:jc w:val="center"/></w:pPr><w:r>{drawing}</w:r></w:p>"#
        );
        out.push_str(&self.caption(caption)?);
        Ok(out)
    }

    fn callout(&mut self, tone: Tone, title: Option<&str>, runs: &[Run]) -> Result<String> {
        let (fill, edge) = match tone {
            Tone::Info => ("EAF2FB", self.palette.accent),
            Tone::Warning => ("FFF4E5", 0xED7D31),
            Tone::Success => ("EAF5EA", 0x70AD47),
            Tone::Note => ("F2F2F2", self.palette.muted),
        };
        let mut inner = String::new();
        if let Some(title) = title {
            inner.push_str(&self.paragraph(
                None,
                r#"<w:spacing w:before="0" w:after="60"/>"#,
                &[Run::plain(title)],
                &format!(r#"<w:b/><w:color w:val="{}"/>"#, hex(edge)),
            )?);
        }
        inner.push_str(&self.paragraph(
            None,
            r#"<w:spacing w:before="0" w:after="0"/>"#,
            runs,
            "",
        )?);
        Ok(format!(
            r#"<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders><w:left w:val="single" w:sz="24" w:space="0" w:color="{}"/></w:tblBorders><w:tblCellMar><w:top w:w="113" w:type="dxa"/><w:left w:w="170" w:type="dxa"/><w:bottom w:w="113" w:type="dxa"/><w:right w:w="170" w:type="dxa"/></w:tblCellMar><w:tblLook w:val="0000"/></w:tblPr><w:tblGrid><w:gridCol w:w="{}"/></w:tblGrid><w:tr><w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcW w:w="{}" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="{fill}"/></w:tcPr>{inner}</w:tc></w:tr></w:tbl><w:p><w:pPr><w:spacing w:after="120"/></w:pPr></w:p>"#,
            hex(edge),
            self.text_width_twips,
            self.text_width_twips
        ))
    }

    fn kpis(&mut self, items: &[Kpi]) -> Result<String> {
        let count = u32::try_from(items.len()).unwrap_or(1).max(1);
        let width = self.text_width_twips / count;
        let grid: String = (0..count)
            .map(|_| format!(r#"<w:gridCol w:w="{width}"/>"#))
            .collect();
        let mut cells = String::new();
        for item in items {
            let mut inner = self.paragraph(
                None,
                r#"<w:spacing w:before="0" w:after="0"/>"#,
                &[Run::plain(&item.value)],
                &format!(
                    r#"<w:b/><w:color w:val="{}"/><w:sz w:val="44"/><w:szCs w:val="44"/>"#,
                    hex(self.palette.primary)
                ),
            )?;
            inner.push_str(&self.paragraph(
                None,
                r#"<w:spacing w:before="0" w:after="0"/>"#,
                &[Run::plain(&item.label)],
                &format!(
                    r#"<w:color w:val="{}"/><w:sz w:val="18"/><w:szCs w:val="18"/>"#,
                    hex(self.palette.muted)
                ),
            )?);
            if let Some(delta) = &item.delta {
                let colour = if delta
                    .trim_start()
                    .starts_with(['-', '\u{2212}', '\u{25BC}'])
                {
                    "C00000"
                } else {
                    "2E7D32"
                };
                inner.push_str(&self.paragraph(
                    None,
                    r#"<w:spacing w:before="0" w:after="0"/>"#,
                    &[Run::plain(delta)],
                    &format!(
                        r#"<w:color w:val="{colour}"/><w:sz w:val="18"/><w:szCs w:val="18"/>"#
                    ),
                )?);
            }
            cells.push_str(&format!(
                r#"<w:tc><w:tcPr><w:tcW w:w="{width}" w:type="dxa"/><w:tcBorders><w:top w:val="single" w:sz="18" w:color="{}"/></w:tcBorders></w:tcPr>{inner}</w:tc>"#,
                hex(self.palette.accent)
            ));
        }
        Ok(format!(
            r#"<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="85" w:type="dxa"/><w:left w:w="57" w:type="dxa"/><w:right w:w="170" w:type="dxa"/></w:tblCellMar><w:tblLook w:val="0000"/></w:tblPr><w:tblGrid>{grid}</w:tblGrid><w:tr><w:trPr><w:cantSplit/></w:trPr>{cells}</w:tr></w:tbl><w:p><w:pPr><w:spacing w:after="120"/></w:pPr></w:p>"#
        ))
    }

    fn heading(&mut self, level: u8, runs: &[Run]) -> Result<String> {
        if self.last_heading > 0 && level > self.last_heading + 1 {
            let text: String = runs.iter().map(|run| run.text.as_str()).collect();
            self.findings.push(Finding::new(
                format!("heading \"{text}\""),
                format!("jumps from level {} to level {level}; use the next level down so the outline and navigation read correctly", self.last_heading),
            ));
        }
        self.last_heading = level;
        self.next_bookmark += 1;
        let id = self.next_bookmark;
        let bookmark = format!("_Toc{id:06}");
        let content = self.runs(runs, "")?;
        Ok(format!(
            r#"<w:p><w:pPr><w:pStyle w:val="Heading{level}"/></w:pPr><w:bookmarkStart w:id="{id}" w:name="{bookmark}"/>{content}<w:bookmarkEnd w:id="{id}"/></w:p>"#
        ))
    }

    pub(super) fn toc(&mut self, depth: u8) -> Result<String> {
        let tab = self.text_width_twips.saturating_sub(10);
        let mut out = self.paragraph(Some("TOCHeading"), "", &[Run::plain("Contents")], "")?;
        let entries: Vec<(u8, String, String)> = self
            .bookmarks
            .iter()
            .filter(|(level, _, _)| *level <= depth)
            .cloned()
            .collect();
        let instruction = format!(r#" TOC \o "1-{depth}" \h \z \u "#);
        if entries.is_empty() {
            out.push_str(&format!(
                r#"<w:p><w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/></w:r><w:r><w:instrText xml:space="preserve">{instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Update this table to list the headings.</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>"#
            ));
            return Ok(out);
        }
        for (index, (level, text, bookmark)) in entries.iter().enumerate() {
            let style = format!("TOC{}", (*level).min(3));
            let begin = if index == 0 {
                format!(
                    r#"<w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/></w:r><w:r><w:instrText xml:space="preserve">{instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>"#
                )
            } else {
                String::new()
            };
            let end = if index + 1 == entries.len() {
                r#"<w:r><w:fldChar w:fldCharType="end"/></w:r>"#
            } else {
                ""
            };
            out.push_str(&format!(
                r#"<w:p><w:pPr><w:pStyle w:val="{style}"/><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="{tab}"/></w:tabs></w:pPr>{begin}<w:hyperlink w:anchor="{bookmark}" w:history="1"><w:r><w:t xml:space="preserve">{}</w:t></w:r><w:r><w:tab/></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGEREF {bookmark} \h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>{}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:hyperlink>{end}</w:p>"#,
                escape(&clean(text)),
                index + 1
            ));
        }
        Ok(out)
    }

    pub(super) fn block(&mut self, block: &Block) -> Result<String> {
        match block {
            Block::Heading { level, runs } => self.heading(*level, runs),
            Block::Paragraph { runs, style, align } => {
                let style_id = match style {
                    ParaStyle::Normal => None,
                    ParaStyle::Lead => Some("Lead"),
                    ParaStyle::Note => Some("Note"),
                    ParaStyle::Caption => Some("Caption"),
                    ParaStyle::Small => Some("Small"),
                };
                let justify = match align {
                    Some(Align::Centre) => r#"<w:jc w:val="center"/>"#,
                    Some(Align::Right) => r#"<w:jc w:val="right"/>"#,
                    Some(Align::Justify) => r#"<w:jc w:val="both"/>"#,
                    _ => "",
                };
                self.paragraph(style_id, justify, runs, "")
            }
            Block::List {
                ordered,
                start,
                items,
            } => self.list(*ordered, *start, items, 0, None),
            Block::Table {
                columns,
                has_header,
                rows,
                caption,
                look,
            } => self.table(columns, *has_header, rows, caption.as_deref(), *look),
            Block::Image {
                path,
                alt,
                width,
                caption,
                align,
            } => self.image(path, alt, *width, caption.as_deref(), *align),
            Block::Chart {
                chart,
                caption,
                width,
            } => self.chart(chart, caption.as_deref(), *width),
            Block::Callout { tone, title, runs } => self.callout(*tone, title.as_deref(), runs),
            Block::Quote { runs, attribution } => {
                let mut out = self.paragraph(Some("Quote"), "", runs, "")?;
                if let Some(who) = attribution {
                    out.push_str(&self.paragraph(
                        None,
                        r#"<w:jc w:val="right"/>"#,
                        &[Run::plain(format!("\u{2014} {who}"))],
                        &format!(r#"<w:color w:val="{}"/>"#, hex(self.palette.muted)),
                    )?);
                }
                Ok(out)
            }
            Block::Code { text, .. } => {
                let lines: Vec<&str> = text.trim_end_matches('\n').split('\n').collect();
                let mut out = String::new();
                for (index, line) in lines.iter().enumerate() {
                    let before = if index == 0 {
                        r#"<w:spacing w:before="120"/>"#
                    } else {
                        ""
                    };
                    out.push_str(&format!(
                        r#"<w:p><w:pPr><w:pStyle w:val="CodeBlock"/>{before}</w:pPr>{}</w:p>"#,
                        text_runs(line, "")
                    ));
                }
                out.push_str(r#"<w:p><w:pPr><w:spacing w:after="60"/></w:pPr></w:p>"#);
                Ok(out)
            }
            Block::Kpis { items } => self.kpis(items),
            Block::PageBreak => Ok(String::from(
                r#"<w:p><w:r><w:br w:type="page"/></w:r></w:p>"#,
            )),
            Block::Rule => Ok(format!(
                r#"<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="{}"/></w:pBdr><w:spacing w:after="240"/></w:pPr></w:p>"#,
                hex(self.palette.light)
            )),
            Block::Toc => self.toc(3),
        }
    }
}

pub(super) fn heading_outline(blocks: &[Block]) -> Vec<(u8, String, String)> {
    let mut found = Vec::new();
    let mut counter = 0u32;
    for block in blocks {
        if let Block::Heading { level, runs } = block {
            counter += 1;
            let text: String = runs
                .iter()
                .filter(|run| run.footnote.is_none())
                .map(|run| run.text.as_str())
                .collect();
            found.push((*level, text, format!("_Toc{counter:06}")));
        }
    }
    found
}
