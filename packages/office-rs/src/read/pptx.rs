use crate::error::{Result, malformed};
use crate::package::Package;
use crate::read::ReadOptions;
use crate::read::range::numbers;
use crate::read::view::{View, plural};
use crate::xml::Element;

const EMU_PER_CM: f64 = 360_000.0;

fn paragraph_text(paragraph: &Element) -> String {
    let mut out = String::new();
    for child in paragraph.elements() {
        match child.local() {
            "r" | "fld" => {
                if let Some(text) = child.child("t") {
                    out.push_str(&text.text());
                }
            }
            "br" => out.push_str(" ↵ "),
            _ => {}
        }
    }
    out
}

fn paragraphs(body: &Element) -> Vec<(usize, String)> {
    body.children_named("p")
        .map(|paragraph| {
            let level = paragraph
                .child("pPr")
                .and_then(|pr| pr.attr("lvl"))
                .and_then(|lvl| lvl.parse::<usize>().ok())
                .unwrap_or(0);
            (level, paragraph_text(paragraph))
        })
        .collect()
}

fn non_visual(shape: &Element) -> Option<&Element> {
    shape
        .elements()
        .find(|child| child.local().starts_with("nv"))
        .and_then(|nv| nv.child("cNvPr"))
}

fn placeholder_kind(shape: &Element) -> Option<String> {
    let nv = shape
        .elements()
        .find(|child| child.local().starts_with("nv"))?;
    let placeholder = nv.child("nvPr")?.child("ph")?;
    Some(
        placeholder
            .attr("type")
            .map_or_else(|| String::from("placeholder"), str::to_string),
    )
}

fn chart_summary(package: &Package, slide_part: &str, frame: &Element) -> String {
    let Some(chart_ref) = frame.descendants("chart").into_iter().next() else {
        return String::from("chart");
    };
    let Some(id) = chart_ref.attr_q("r:id").or_else(|| chart_ref.attr("id")) else {
        return String::from("chart");
    };
    let target = package
        .relationships(slide_part)
        .ok()
        .and_then(|rels| rels.into_iter().find(|rel| rel.id == id))
        .map(|rel| rel.target);
    let Some(chart) = target.and_then(|part| package.xml(&part).ok().flatten()) else {
        return String::from("chart");
    };
    let kinds: Vec<String> = chart
        .descendants("plotArea")
        .first()
        .map(|area| {
            area.elements()
                .map(Element::local)
                .filter(|name| name.ends_with("Chart"))
                .map(|name| name.trim_end_matches("Chart").to_string())
                .collect()
        })
        .unwrap_or_default();
    let series: Vec<String> = chart
        .descendants("ser")
        .into_iter()
        .filter_map(|ser| ser.child("tx").map(Element::text))
        .filter(|name| !name.is_empty())
        .collect();
    let mut summary = format!("chart: {}", kinds.join("+"));
    if !series.is_empty() {
        summary.push_str(&format!(", series {}", series.join(", ")));
    }
    summary
}

struct SlideContext<'a> {
    package: &'a Package,
    part: &'a str,
    number: usize,
}

fn shape_lines(context: &SlideContext<'_>, tree: &Element, view: &mut View) {
    for shape in tree.elements() {
        let local = shape.local();
        if local == "grpSp" {
            shape_lines(context, shape, view);
            continue;
        }
        if !matches!(local, "sp" | "pic" | "graphicFrame" | "cxnSp") {
            continue;
        }
        let Some(properties) = non_visual(shape) else {
            continue;
        };
        let id = properties.attr("id").unwrap_or("?");
        let name = properties.attr("name").unwrap_or_default();
        let locator = format!("s{}.{id}", context.number);
        match local {
            "pic" => {
                let description = properties.attr("descr").unwrap_or_default();
                view.item(&locator, &format!("[image] \"{name}\": {description}"));
            }
            "graphicFrame" => {
                if let Some(table) = shape.descendants("tbl").first() {
                    let rows: Vec<&Element> = table.children_named("tr").collect();
                    let columns = rows
                        .iter()
                        .map(|row| row.children_named("tc").count())
                        .max()
                        .unwrap_or(0);
                    view.item(
                        &locator,
                        &format!("[table {}×{columns}] \"{name}\"", rows.len()),
                    );
                    for (index, row) in rows.iter().enumerate() {
                        let cells: Vec<String> = row
                            .children_named("tc")
                            .map(|cell| {
                                cell.descendants("p")
                                    .into_iter()
                                    .map(paragraph_text)
                                    .collect::<Vec<_>>()
                                    .join(" / ")
                            })
                            .collect();
                        view.item(
                            &format!("{locator}.r{}", index + 1),
                            &format!("| {} |", cells.join(" | ")),
                        );
                    }
                } else {
                    let summary = chart_summary(context.package, context.part, shape);
                    view.item(&locator, &format!("[{summary}] \"{name}\""));
                }
            }
            _ => {
                let kind = placeholder_kind(shape).unwrap_or_else(|| String::from("shape"));
                let texts = shape.child("txBody").map(paragraphs).unwrap_or_default();
                let filled: Vec<&(usize, String)> =
                    texts.iter().filter(|(_, text)| !text.is_empty()).collect();
                match filled.as_slice() {
                    [] => view.item(&locator, &format!("[{kind}] \"{name}\" (empty)")),
                    [(_, only)] if texts.len() == 1 => {
                        view.item(&locator, &format!("[{kind}] \"{name}\": {only}"));
                    }
                    _ => {
                        view.item(&locator, &format!("[{kind}] \"{name}\""));
                        for (index, (level, text)) in texts.iter().enumerate() {
                            view.item(
                                &format!("{locator}.p{}", index + 1),
                                &format!("{}• {text}", "  ".repeat(*level)),
                            );
                        }
                    }
                }
            }
        }
    }
}

fn layout_name(package: &Package, slide_part: &str) -> Option<String> {
    let layout = package
        .related(slide_part, "slideLayout")
        .ok()?
        .into_iter()
        .next()?;
    let root = package.xml(&layout).ok()??;
    root.child("cSld")?.attr("name").map(str::to_string)
}

fn notes_text(package: &Package, slide_part: &str) -> Option<String> {
    let notes = package
        .related(slide_part, "notesSlide")
        .ok()?
        .into_iter()
        .next()?;
    let root = package.xml(&notes).ok()??;
    let tree = root.child("cSld")?.child("spTree")?;
    let body = tree
        .children_named("sp")
        .find(|shape| placeholder_kind(shape).as_deref() == Some("body"))?;
    let text = body
        .child("txBody")
        .map(paragraphs)
        .unwrap_or_default()
        .into_iter()
        .map(|(_, text)| text)
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>()
        .join(" / ");
    Some(text).filter(|text| !text.is_empty())
}

fn size_label(presentation: &Element) -> String {
    let Some(size) = presentation.child("sldSz") else {
        return String::new();
    };
    let cx = size
        .attr("cx")
        .and_then(|v| v.parse::<f64>().ok())
        .unwrap_or(0.0);
    let cy = size
        .attr("cy")
        .and_then(|v| v.parse::<f64>().ok())
        .unwrap_or(0.0);
    if cx <= 0.0 || cy <= 0.0 {
        return String::new();
    }
    let ratio = cx / cy;
    let shape = if (ratio - 16.0 / 9.0).abs() < 0.02 {
        "16:9 "
    } else if (ratio - 4.0 / 3.0).abs() < 0.02 {
        "4:3 "
    } else if (ratio - 16.0 / 10.0).abs() < 0.02 {
        "16:10 "
    } else {
        ""
    };
    format!(
        ", {shape}({:.1} × {:.1} cm)",
        cx / EMU_PER_CM,
        cy / EMU_PER_CM
    )
}

pub(super) fn view(bytes: &[u8], options: &ReadOptions) -> Result<String> {
    let package = Package::open(bytes)?;
    let main = package
        .main_part()
        .unwrap_or_else(|_| String::from("ppt/presentation.xml"));
    let presentation = package
        .xml(&main)?
        .ok_or_else(|| malformed("the package has no PowerPoint presentation part"))?;
    let relationships = package.relationships(&main)?;
    let slides: Vec<String> = presentation
        .child("sldIdLst")
        .map(|list| {
            list.children_named("sldId")
                .filter_map(|slide| {
                    let id = slide.attr_q("r:id").or_else(|| slide.attr("id"))?;
                    relationships
                        .iter()
                        .find(|rel| rel.id == id)
                        .map(|rel| rel.target.clone())
                })
                .collect()
        })
        .unwrap_or_default();
    let selected = match options.range.as_deref() {
        Some(spec) => numbers(spec, slides.len())?,
        None => (1..=slides.len()).collect(),
    };
    let mut view = View::new(options.max_lines);
    for number in selected {
        let Some(part) = slides.get(number - 1) else {
            continue;
        };
        let Some(slide) = package.xml(part)? else {
            continue;
        };
        let hidden = if slide.attr("show") == Some("0") {
            " (hidden)"
        } else {
            ""
        };
        let layout = layout_name(&package, part).unwrap_or_else(|| String::from("unknown"));
        view.line(format!("slide {number}  layout \"{layout}\"{hidden}"));
        if let Some(tree) = slide.child("cSld").and_then(|c| c.child("spTree")) {
            let context = SlideContext {
                package: &package,
                part,
                number,
            };
            shape_lines(&context, tree, &mut view);
        }
        if let Some(notes) = notes_text(&package, part) {
            view.item(&format!("s{number}.notes"), &notes);
        }
        if view.full() {
            break;
        }
    }
    let body = view.finish("pass range, such as 3-6, or a smaller offset and limit");
    Ok(format!(
        "PowerPoint presentation, {}{}\nLocators: sN.K is shape id K on slide N; sN.K.pM its paragraph M; sN.notes the speaker notes.\n{body}",
        plural(slides.len(), "slide", "slides"),
        size_label(&presentation)
    ))
}

#[cfg(test)]
#[path = "pptx_tests.rs"]
mod tests;
