use crate::error::{Result, malformed};
use crate::package::Package;
use crate::read::ReadOptions;
use crate::read::view::{View, plural};
use crate::xml::{Element, Node};

const LINE_BREAK: &str = " ↵ ";

#[derive(Default)]
struct Marks {
    tracked: bool,
    images: usize,
}

fn image_marker(drawing: &Element) -> String {
    let label = drawing
        .descendants("docPr")
        .first()
        .and_then(|pr| {
            pr.attr("descr")
                .filter(|text| !text.is_empty())
                .or_else(|| pr.attr("name"))
        })
        .unwrap_or("picture")
        .to_string();
    format!("[image: {label}]")
}

fn run_text(run: &Element, marks: &mut Marks, out: &mut String) {
    for child in run.elements() {
        match child.local() {
            "t" | "delText" => out.push_str(&child.text()),
            "tab" | "ptab" => out.push('\t'),
            "br" | "cr" => out.push_str(LINE_BREAK),
            "noBreakHyphen" | "softHyphen" => out.push('-'),
            "drawing" => {
                marks.images += 1;
                out.push_str(&image_marker(child));
            }
            "pict" | "object" => {
                marks.images += 1;
                out.push_str("[image]");
            }
            "footnoteReference" => {
                out.push_str(&format!("[^{}]", child.attr("id").unwrap_or("?")));
            }
            "endnoteReference" => {
                out.push_str(&format!("[^e{}]", child.attr("id").unwrap_or("?")));
            }
            _ => {}
        }
    }
}

fn inline_text(element: &Element, marks: &mut Marks, out: &mut String) {
    for node in &element.children {
        let Node::Element(child) = node else {
            continue;
        };
        match child.local() {
            "r" => run_text(child, marks, out),
            "ins" | "moveTo" => {
                marks.tracked = true;
                out.push_str("[+");
                inline_text(child, marks, out);
                out.push_str("+]");
            }
            "del" | "moveFrom" => {
                marks.tracked = true;
                out.push_str("[-");
                inline_text(child, marks, out);
                out.push_str("-]");
            }
            "pPr" | "rPr" | "sectPr" => {}
            _ => inline_text(child, marks, out),
        }
    }
}

fn paragraph_text(paragraph: &Element, marks: &mut Marks) -> String {
    let mut out = String::new();
    inline_text(paragraph, marks, &mut out);
    out
}

fn flat_text(element: &Element, marks: &mut Marks) -> String {
    element
        .descendants("p")
        .into_iter()
        .map(|paragraph| paragraph_text(paragraph, marks))
        .filter(|text| !text.trim().is_empty())
        .collect::<Vec<_>>()
        .join(" / ")
}

fn paragraph_line(paragraph: &Element, marks: &mut Marks) -> String {
    let properties = paragraph.child("pPr");
    let style = properties
        .and_then(|pr| pr.child("pStyle"))
        .and_then(|style| style.attr("val"))
        .unwrap_or("Normal");
    let list_level = properties
        .and_then(|pr| pr.child("numPr"))
        .map(|numbering| {
            numbering
                .child("ilvl")
                .and_then(|level| level.attr("val"))
                .and_then(|value| value.parse::<usize>().ok())
                .unwrap_or(0)
        });
    let before = marks.tracked;
    marks.tracked = false;
    let text = paragraph_text(paragraph, marks);
    let tracked = marks.tracked;
    marks.tracked = before || tracked;
    let bullet = list_level
        .map(|level| format!("{}- ", "  ".repeat(level)))
        .unwrap_or_default();
    let suffix = if tracked { "  (tracked changes)" } else { "" };
    format!("[{style}] {bullet}{text}{suffix}")
}

fn table_lines(table: &Element, locator: &str, marks: &mut Marks, view: &mut View) {
    let rows: Vec<&Element> = table.children_named("tr").collect();
    let columns = rows
        .iter()
        .map(|row| row.children_named("tc").count())
        .max()
        .unwrap_or(0);
    view.item(locator, &format!("[Table {}×{columns}]", rows.len()));
    for (index, row) in rows.iter().enumerate() {
        let cells: Vec<String> = row
            .children_named("tc")
            .map(|cell| flat_text(cell, marks).replace('|', "\\|"))
            .collect();
        view.item(
            &format!("{locator}.r{}", index + 1),
            &format!("| {} |", cells.join(" | ")),
        );
    }
}

fn block_elements(body: &Element) -> Vec<&Element> {
    body.elements()
        .filter(|element| matches!(element.local(), "p" | "tbl" | "sdt"))
        .collect()
}

fn pages_from_app(package: &Package) -> Option<String> {
    let app = package.xml("docProps/app.xml").ok().flatten()?;
    let pages = app.child("Pages")?.text();
    pages
        .trim()
        .parse::<usize>()
        .ok()
        .map(|count| format!("about {} when last saved", plural(count, "page", "pages")))
}

fn side_parts(package: &Package, main: &str, marks: &mut Marks, view: &mut View) -> Result<()> {
    let relationships = package.relationships(main)?;
    let mut counters = (0usize, 0usize);
    for rel in relationships.iter().filter(|rel| !rel.external) {
        let label = match rel.kind.as_str() {
            "header" => {
                counters.0 += 1;
                format!("header{}", counters.0)
            }
            "footer" => {
                counters.1 += 1;
                format!("footer{}", counters.1)
            }
            _ => continue,
        };
        if let Some(part) = package.xml(&rel.target)? {
            let text = flat_text(&part, marks);
            if !text.is_empty() {
                view.item(&label, &text);
            }
        }
    }
    for (kind, item, prefix) in [
        ("footnotes", "footnote", "fn"),
        ("endnotes", "endnote", "en"),
    ] {
        for target in package.related(main, kind)? {
            let Some(part) = package.xml(&target)? else {
                continue;
            };
            for note in part.children_named(item) {
                if note.attr("type").is_some_and(|kind| kind != "normal") {
                    continue;
                }
                let id = note.attr("id").unwrap_or("?");
                view.item(&format!("{prefix}{id}"), flat_text(note, marks).trim());
            }
        }
    }
    for target in package.related(main, "comments")? {
        let Some(part) = package.xml(&target)? else {
            continue;
        };
        for comment in part.children_named("comment") {
            let id = comment.attr("id").unwrap_or("?");
            let author = comment.attr("author").unwrap_or("unknown");
            view.item(
                &format!("c{id}"),
                &format!("[{author}] {}", flat_text(comment, marks)),
            );
        }
    }
    Ok(())
}

pub(super) fn view(bytes: &[u8], options: &ReadOptions) -> Result<String> {
    let package = Package::open(bytes)?;
    let main = package
        .main_part()
        .unwrap_or_else(|_| String::from("word/document.xml"));
    let root = package
        .xml(&main)?
        .ok_or_else(|| malformed("the package has no Word document part"))?;
    let body = root
        .child("body")
        .ok_or_else(|| malformed("the Word document has no body"))?;
    let blocks = block_elements(body);
    let mut marks = Marks::default();
    let mut lines = View::new(options.max_lines);
    let mut tables = 0usize;
    for (index, block) in blocks.iter().enumerate() {
        let locator = format!("b{}", index + 1);
        match block.local() {
            "tbl" => {
                tables += 1;
                table_lines(block, &locator, &mut marks, &mut lines);
            }
            "sdt" => {
                let content = block.child("sdtContent").unwrap_or(block);
                let text = flat_text(content, &mut marks);
                lines.item(&locator, &format!("[Content control] {text}"));
            }
            _ => {
                let text = paragraph_line(block, &mut marks);
                lines.item(&locator, &text);
            }
        }
        if lines.full() {
            break;
        }
    }
    side_parts(&package, &main, &mut marks, &mut lines)?;
    let mut summary = vec![
        String::from("Word document"),
        plural(blocks.len(), "block", "blocks"),
    ];
    if tables > 0 {
        summary.push(plural(tables, "table", "tables"));
    }
    if marks.images > 0 {
        summary.push(plural(marks.images, "image", "images"));
    }
    if marks.tracked {
        summary.push(String::from("has tracked changes"));
    }
    if let Some(pages) = pages_from_app(&package) {
        summary.push(pages);
    }
    let body = lines.finish("pass a smaller offset and limit to page through it");
    Ok(format!(
        "{}\nLocators: bN is body block N, bN.rM a table row, header/footer/fn/en/c parts follow.\n{body}",
        summary.join(", ")
    ))
}

#[cfg(test)]
#[path = "docx_tests.rs"]
mod tests;
