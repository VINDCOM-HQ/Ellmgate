use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value};

use crate::assets::Assets;
use crate::error::{Result, malformed};
use crate::flow::{Block, parse_blocks};
use crate::package::{Package, rels_path};
use crate::write::theme;
use crate::write::{Finding, Written, invalid, plural};
use crate::xml::{self, Element, Node};

use super::body::{Bases, Body};
use super::styles::{W_NS, numbering_fragments, styles_xml};

const OPERATIONS: &str = "replaceText, insert, replace, delete, setProperties, appendParagraphs";
const DEFAULT_TEXT_WIDTH: u32 = 9026;
const WRAP_NS: &str = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing""#;
const ACTIVE_RELATIONSHIPS: [&str; 3] = ["vbaProject", "attachedTemplate", "oleObject"];

enum Position {
    Start,
    End,
    Before(usize),
    After(usize),
}

enum Operation {
    Replace {
        find: String,
        with: String,
        match_case: bool,
        all: bool,
        optional: bool,
    },
    Insert(Position, Vec<Block>),
    Swap(usize, usize, Vec<Block>),
    Delete(usize, usize),
    Properties(Vec<(&'static str, String)>),
}

fn text(object: &Map<String, Value>, key: &str, at: &str) -> Result<Option<String>> {
    match object.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => Ok(Some(text.clone())),
        Some(_) => Err(invalid(format!("{at}.{key}: must be text"))),
    }
}

fn locator(text: &str, count: usize, at: &str) -> Result<usize> {
    let number = text
        .trim()
        .strip_prefix('b')
        .filter(|rest| !rest.contains('.'))
        .and_then(|rest| rest.parse::<usize>().ok())
        .ok_or_else(|| {
            invalid(format!(
                "{at}: \"{text}\" is not a block locator such as b12 (from the read tool)"
            ))
        })?;
    if number == 0 || number > count {
        return Err(invalid(format!(
            "{at}: {text} does not exist; the document has {count} blocks (b1 to b{count})"
        )));
    }
    Ok(number)
}

fn span(text: &str, count: usize, at: &str) -> Result<(usize, usize)> {
    let (first, last) = text.split_once(['-', ':']).unwrap_or((text, text));
    let first = locator(first, count, at)?;
    let last = locator(last, count, at)?;
    if last < first {
        return Err(invalid(format!("{at}: {text} runs backwards")));
    }
    Ok((first, last))
}

fn content(object: &Map<String, Value>, key: &str, at: &str) -> Result<Vec<Block>> {
    let items = object.get(key).and_then(Value::as_array).ok_or_else(|| {
        invalid(format!(
            "{at}: needs {key}, an array of blocks (Markdown text or typed objects)"
        ))
    })?;
    let mut footnotes = Vec::new();
    let blocks = parse_blocks(items, &format!("{at}.{key}"), &mut footnotes)?;
    if !footnotes.is_empty() {
        return Err(invalid(format!(
            "{at}: footnotes cannot be added by an edit yet; write them as plain text"
        )));
    }
    Ok(blocks)
}

fn operation(value: &Value, index: usize, count: usize) -> Result<Operation> {
    let at = format!("operations[{index}]");
    let object = value
        .as_object()
        .ok_or_else(|| invalid(format!("{at}: an operation is an object with type")))?;
    let kind = text(object, "type", &at)?.unwrap_or_default();
    Ok(match kind.as_str() {
        "replaceText" => Operation::Replace {
            find: text(object, "find", &at)?
                .filter(|find| !find.is_empty())
                .ok_or_else(|| invalid(format!("{at}: replaceText needs find")))?,
            with: text(object, "replace", &at)?.unwrap_or_default(),
            match_case: object
                .get("matchCase")
                .and_then(Value::as_bool)
                .unwrap_or(true),
            all: object.get("all").and_then(Value::as_bool).unwrap_or(true),
            optional: object
                .get("optional")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        },
        "insert" => {
            let position = match (
                text(object, "after", &at)?,
                text(object, "before", &at)?,
                text(object, "at", &at)?.as_deref(),
            ) {
                (Some(after), _, _) => Position::After(locator(&after, count, &at)?),
                (_, Some(before), _) => Position::Before(locator(&before, count, &at)?),
                (_, _, Some("start")) => Position::Start,
                (_, _, Some("end")) | (_, _, None) => Position::End,
                (_, _, Some(other)) => {
                    return Err(invalid(format!("{at}.at: \"{other}\" is not start or end")));
                }
            };
            Operation::Insert(position, content(object, "content", &at)?)
        }
        "appendParagraphs" => Operation::Insert(Position::End, content(object, "paragraphs", &at)?),
        "replace" | "delete" => {
            let target = text(object, "target", &at)?.ok_or_else(|| {
                invalid(format!("{at}: {kind} needs target, such as b4 or b4-b6"))
            })?;
            let (first, last) = span(&target, count, &at)?;
            if kind == "delete" {
                Operation::Delete(first, last)
            } else {
                Operation::Swap(first, last, content(object, "content", &at)?)
            }
        }
        "setProperties" => {
            let mut fields = Vec::new();
            for (key, element) in [
                ("title", "dc:title"),
                ("subject", "dc:subject"),
                ("author", "dc:creator"),
                ("keywords", "cp:keywords"),
                ("description", "dc:description"),
            ] {
                if let Some(value) = text(object, key, &at)? {
                    fields.push((element, value));
                }
            }
            Operation::Properties(fields)
        }
        other => {
            return Err(invalid(format!(
                "{at}.type: \"{other}\" is not an edit; use {OPERATIONS}"
            )));
        }
    })
}

fn refuse_active_content(package: &Package, main: &str) -> Result<()> {
    let macro_part = package.names().any(|name| {
        let lower = name.to_ascii_lowercase();
        lower.ends_with("vbaproject.bin") || lower.contains("/activex/")
    });
    let active_rel = package
        .relationships(main)?
        .iter()
        .any(|rel| ACTIVE_RELATIONSHIPS.contains(&rel.kind.as_str()));
    if macro_part || active_rel {
        return Err(invalid(
            "this document holds macro code, ActiveX controls, embedded objects or a linked template, so it is not edited; save a macro-free copy first",
        ));
    }
    Ok(())
}

fn visit_text(element: &mut Element, visit: &mut dyn FnMut(&mut Element)) {
    for node in &mut element.children {
        if let Node::Element(child) = node {
            match child.local() {
                "t" => visit(child),
                "del" | "moveFrom" | "instrText" | "rPr" | "pPr" => {}
                _ => visit_text(child, visit),
            }
        }
    }
}

fn element_text(element: &Element) -> String {
    element.text()
}

fn set_text(element: &mut Element, value: String) {
    let needs_space = value.starts_with(' ') || value.ends_with(' ');
    element.children = if value.is_empty() {
        Vec::new()
    } else {
        vec![Node::Text(value)]
    };
    if needs_space && element.attr_q("xml:space").is_none() {
        element
            .attrs
            .push((String::from("xml:space"), String::from("preserve")));
    }
}

fn fold(ch: char, match_case: bool) -> char {
    if match_case {
        ch
    } else {
        ch.to_lowercase().next().unwrap_or(ch)
    }
}

struct Replacement<'a> {
    find: &'a [char],
    with: &'a str,
    match_case: bool,
    remaining: usize,
}

fn replace_in_paragraph(paragraph: &mut Element, job: &mut Replacement<'_>) -> usize {
    let mut pieces: Vec<Vec<char>> = Vec::new();
    visit_text(paragraph, &mut |node| {
        pieces.push(element_text(node).chars().collect())
    });
    let joined: Vec<char> = pieces.iter().flatten().copied().collect();
    let folded: Vec<char> = joined.iter().map(|ch| fold(*ch, job.match_case)).collect();
    let needle: Vec<char> = job
        .find
        .iter()
        .map(|ch| fold(*ch, job.match_case))
        .collect();
    let mut matches = Vec::new();
    let mut start = 0;
    while job.remaining > 0 && start + needle.len() <= folded.len() {
        if folded[start..start + needle.len()] == needle[..] {
            matches.push(start);
            job.remaining -= 1;
            start += needle.len();
        } else {
            start += 1;
        }
    }
    if matches.is_empty() {
        return 0;
    }
    let owners: Vec<usize> = pieces
        .iter()
        .enumerate()
        .flat_map(|(index, piece)| std::iter::repeat_n(index, piece.len()))
        .collect();
    let mut rebuilt: Vec<String> = vec![String::new(); pieces.len()];
    let mut position = 0;
    let mut next = matches.iter().peekable();
    while position < joined.len() {
        if next.peek().is_some_and(|start| **start == position) {
            next.next();
            rebuilt[owners[position]].push_str(job.with);
            position += needle.len();
            continue;
        }
        rebuilt[owners[position]].push(joined[position]);
        position += 1;
    }
    let mut slots = rebuilt.into_iter();
    visit_text(paragraph, &mut |node| {
        if let Some(value) = slots.next() {
            set_text(node, value);
        }
    });
    matches.len()
}

fn replace_everywhere(root: &mut Element, job: &mut Replacement<'_>) -> usize {
    let mut total = 0;
    for node in &mut root.children {
        if job.remaining == 0 {
            break;
        }
        if let Node::Element(child) = node {
            total += if child.local() == "p" {
                replace_in_paragraph(child, job)
            } else {
                replace_everywhere(child, job)
            };
        }
    }
    total
}

fn max_attr(root: &Element, local: &str, attr: &str) -> u32 {
    root.descendants(local)
        .iter()
        .filter_map(|element| {
            element
                .attr(attr)
                .and_then(|value| value.parse::<u32>().ok())
        })
        .max()
        .unwrap_or(0)
}

fn max_numbered(package: &Package, prefix: &str) -> usize {
    package
        .names()
        .filter_map(|name| name.strip_prefix(prefix))
        .filter_map(|rest| rest.split('.').next())
        .filter_map(|digits| digits.parse::<usize>().ok())
        .max()
        .unwrap_or(0)
}

fn text_width(body: &Element) -> u32 {
    let Some(section) = body.child("sectPr") else {
        return DEFAULT_TEXT_WIDTH;
    };
    let width = section
        .child("pgSz")
        .and_then(|size| size.attr("w"))
        .and_then(|w| w.parse::<u32>().ok());
    let margins = section.child("pgMar").map(|margin| {
        let side = |key: &str| {
            margin
                .attr(key)
                .and_then(|value| value.parse::<u32>().ok())
                .unwrap_or(1440)
        };
        side("left") + side("right")
    });
    match (width, margins) {
        (Some(width), Some(margins)) if width > margins => width - margins,
        _ => DEFAULT_TEXT_WIDTH,
    }
}

fn parse_fragment(markup: &str) -> Result<Vec<Node>> {
    let wrapper = xml::parse(&format!("<w:body {WRAP_NS}>{markup}</w:body>"))?;
    Ok(wrapper.children)
}

struct Plan {
    before: HashMap<usize, Vec<Node>>,
    after: HashMap<usize, Vec<Node>>,
    removed: HashSet<usize>,
    start: Vec<Node>,
    end: Vec<Node>,
}

fn claim(removed: &mut HashSet<usize>, first: usize, last: usize) -> Result<()> {
    for number in first..=last {
        if !removed.insert(number) {
            return Err(invalid(format!(
                "b{number} is changed by two operations; combine them into one"
            )));
        }
    }
    Ok(())
}

fn rebuild(body: &mut Element, plan: Plan) {
    let mut children = Vec::with_capacity(body.children.len());
    let mut number = 0;
    let mut start = Some(plan.start);
    let mut before = plan.before;
    let mut after = plan.after;
    let mut end = Some(plan.end);
    for node in std::mem::take(&mut body.children) {
        let is_block = matches!(&node, Node::Element(element) if matches!(element.local(), "p" | "tbl" | "sdt"));
        let is_section = matches!(&node, Node::Element(element) if element.local() == "sectPr");
        if is_section && let Some(tail) = end.take() {
            if let Some(head) = start.take() {
                children.extend(head);
            }
            children.extend(tail);
        }
        if is_block {
            number += 1;
            if let Some(head) = start.take() {
                children.extend(head);
            }
            children.extend(before.remove(&number).unwrap_or_default());
            if !plan.removed.contains(&number) {
                children.push(node);
            }
            children.extend(after.remove(&number).unwrap_or_default());
        } else {
            children.push(node);
        }
    }
    if let Some(head) = start {
        children.extend(head);
    }
    if let Some(tail) = end {
        children.extend(tail);
    }
    let has_paragraph = children
        .iter()
        .any(|node| matches!(node, Node::Element(element) if element.local() == "p"));
    if !has_paragraph {
        let at = children
            .iter()
            .position(|node| matches!(node, Node::Element(element) if element.local() == "sectPr"))
            .unwrap_or(children.len());
        children.insert(
            at,
            Node::Element(Element {
                name: String::from("w:p"),
                ..Element::default()
            }),
        );
    }
    body.children = children;
}

fn ensure_namespace(root: &mut Element, prefix: &str, uri: &str) {
    let key = format!("xmlns:{prefix}");
    if root.attr_q(&key).is_none() {
        root.attrs.push((key, uri.to_string()));
    }
}

fn merge_styles(
    package: &mut Package,
    main: &str,
    palette: &theme::Palette,
    created: &mut Vec<(String, &'static str, &'static str)>,
) -> Result<()> {
    let ours = xml::parse(&styles_xml(palette))?;
    let target = package.related(main, "styles")?.into_iter().next();
    let (name, mut theirs) = match target
        .as_ref()
        .and_then(|name| package.xml(name).transpose())
    {
        Some(found) => (target.clone().unwrap_or_default(), found?),
        None => {
            created.push((
                String::from("styles.xml"),
                "styles",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml",
            ));
            package.set("word/styles.xml", styles_xml(palette).into_bytes());
            return Ok(());
        }
    };
    let existing: HashSet<String> = theirs
        .children_named("style")
        .filter_map(|style| style.attr("styleId").map(str::to_string))
        .collect();
    for style in ours.children_named("style") {
        if style
            .attr("styleId")
            .is_some_and(|id| !existing.contains(id))
        {
            theirs.children.push(Node::Element(style.clone()));
        }
    }
    package.set(&name, xml::document(&theirs).into_bytes());
    Ok(())
}

fn merge_numbering(
    package: &mut Package,
    main: &str,
    lists: &[(u32, bool, u32)],
    created: &mut Vec<(String, &'static str, &'static str)>,
) -> Result<()> {
    if lists.is_empty() {
        return Ok(());
    }
    let target = package.related(main, "numbering")?.into_iter().next();
    let existing = match &target {
        Some(name) => package.xml(name)?,
        None => None,
    };
    let mut root = match existing {
        Some(root) => root,
        None => xml::parse(&format!(r#"<w:numbering xmlns:w="{W_NS}"/>"#))?,
    };
    let base = max_attr(&root, "abstractNum", "abstractNumId");
    let (abstracts, nums) = numbering_fragments(base + 1, base + 2, lists);
    let abstract_nodes = parse_fragment(&abstracts)?;
    let num_nodes = parse_fragment(&nums)?;
    let insert_at = root
        .children
        .iter()
        .rposition(
            |node| matches!(node, Node::Element(element) if element.local() == "abstractNum"),
        )
        .map_or(0, |index| index + 1);
    root.children.splice(insert_at..insert_at, abstract_nodes);
    let num_at = root
        .children
        .iter()
        .rposition(|node| matches!(node, Node::Element(element) if element.local() == "num"))
        .map_or(root.children.len(), |index| index + 1);
    root.children.splice(num_at..num_at, num_nodes);
    let name = target.unwrap_or_else(|| {
        created.push((
            String::from("numbering.xml"),
            "numbering",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml",
        ));
        String::from("word/numbering.xml")
    });
    package.set(&name, xml::document(&root).into_bytes());
    Ok(())
}

fn merge_relationships(
    package: &mut Package,
    main: &str,
    added: &[(String, String, String, bool)],
) -> Result<()> {
    if added.is_empty() {
        return Ok(());
    }
    let name = rels_path(main);
    let mut root = match package.xml(&name)? {
        Some(root) => root,
        None => xml::parse(
            r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>"#,
        )?,
    };
    for (id, kind, target, external) in added {
        let kind_uri =
            format!("http://schemas.openxmlformats.org/officeDocument/2006/relationships/{kind}");
        let mut attrs = vec![
            (String::from("Id"), id.clone()),
            (String::from("Type"), kind_uri),
            (String::from("Target"), target.clone()),
        ];
        if *external {
            attrs.push((String::from("TargetMode"), String::from("External")));
        }
        root.children.push(Node::Element(Element {
            name: String::from("Relationship"),
            attrs,
            children: Vec::new(),
        }));
    }
    package.set(&name, xml::document(&root).into_bytes());
    Ok(())
}

fn merge_content_types(package: &mut Package, overrides: &[(String, &'static str)]) -> Result<()> {
    let mut root = package
        .xml("[Content_Types].xml")?
        .ok_or_else(|| malformed("the package has no [Content_Types].xml"))?;
    let defaults: HashSet<String> = root
        .children_named("Default")
        .filter_map(|item| item.attr("Extension").map(str::to_ascii_lowercase))
        .collect();
    for (extension, kind) in [
        ("png", "image/png"),
        ("jpeg", "image/jpeg"),
        ("gif", "image/gif"),
        (
            "xlsx",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ),
    ] {
        if !defaults.contains(extension) {
            root.children.insert(
                0,
                Node::Element(Element {
                    name: String::from("Default"),
                    attrs: vec![
                        (String::from("Extension"), extension.to_string()),
                        (String::from("ContentType"), kind.to_string()),
                    ],
                    children: Vec::new(),
                }),
            );
        }
    }
    for (part, kind) in overrides {
        root.children.push(Node::Element(Element {
            name: String::from("Override"),
            attrs: vec![
                (String::from("PartName"), format!("/{part}")),
                (String::from("ContentType"), (*kind).to_string()),
            ],
            children: Vec::new(),
        }));
    }
    package.set("[Content_Types].xml", xml::document(&root).into_bytes());
    Ok(())
}

fn set_properties(package: &mut Package, fields: &[(&'static str, String)]) -> Result<()> {
    let name = "docProps/core.xml";
    let mut root = match package.xml(name)? {
        Some(root) => root,
        None => {
            return Err(invalid(
                "the document has no core properties part to update",
            ));
        }
    };
    ensure_namespace(&mut root, "dc", "http://purl.org/dc/elements/1.1/");
    ensure_namespace(
        &mut root,
        "cp",
        "http://schemas.openxmlformats.org/package/2006/metadata/core-properties",
    );
    for (element, value) in fields {
        let local = xml::local_part(element);
        match root.children.iter_mut().find_map(|node| match node {
            Node::Element(child) if child.local() == local => Some(child),
            _ => None,
        }) {
            Some(existing) => existing.children = vec![Node::Text(value.clone())],
            None => root.children.push(Node::Element(Element {
                name: (*element).to_string(),
                attrs: Vec::new(),
                children: vec![Node::Text(value.clone())],
            })),
        }
    }
    package.set(name, xml::document(&root).into_bytes());
    Ok(())
}

fn text_parts(package: &Package, main: &str) -> Result<Vec<String>> {
    let mut names = Vec::new();
    for kind in ["header", "footer", "footnotes", "endnotes"] {
        names.extend(package.related(main, kind)?);
    }
    Ok(names)
}

pub(crate) fn edit(bytes: &[u8], spec: &Value, assets: &dyn Assets) -> Result<Written> {
    let mut package = Package::open(bytes)?;
    let main = package
        .main_part()
        .unwrap_or_else(|_| String::from("word/document.xml"));
    refuse_active_content(&package, &main)?;
    let mut root = package
        .xml(&main)?
        .ok_or_else(|| malformed("the package has no Word document part"))?;
    let count = root
        .child("body")
        .map(|body| {
            body.elements()
                .filter(|element| matches!(element.local(), "p" | "tbl" | "sdt"))
                .count()
        })
        .ok_or_else(|| malformed("the Word document has no body"))?;
    let operations: Vec<Operation> = spec
        .get("operations")
        .and_then(Value::as_array)
        .filter(|items| !items.is_empty())
        .ok_or_else(|| {
            invalid(format!(
                "operations: give at least one edit; edits are {OPERATIONS}"
            ))
        })?
        .iter()
        .enumerate()
        .map(|(index, value)| operation(value, index, count))
        .collect::<Result<_>>()?;
    let palette = theme::palette(spec.get("theme").and_then(Value::as_str))?;
    let mut summary: Vec<String> = Vec::new();
    for operation in &operations {
        if let Operation::Replace {
            find,
            with,
            match_case,
            all,
            optional,
        } = operation
        {
            let needle: Vec<char> = find.chars().collect();
            let mut job = Replacement {
                find: &needle,
                with,
                match_case: *match_case,
                remaining: if *all { usize::MAX } else { 1 },
            };
            let mut found = replace_everywhere(&mut root, &mut job);
            for name in text_parts(&package, &main)? {
                if job.remaining == 0 {
                    break;
                }
                if let Some(mut part) = package.xml(&name)? {
                    let here = replace_everywhere(&mut part, &mut job);
                    if here > 0 {
                        package.set(&name, xml::document(&part).into_bytes());
                        found += here;
                    }
                }
            }
            if found == 0 && !optional {
                return Err(invalid(format!(
                    "\"{find}\" was not found, so nothing was changed; read the document and check the exact text"
                )));
            }
            summary.push(format!(
                "{} of \"{find}\"",
                plural(found, "replacement", "replacements")
            ));
        }
    }
    let body_element = root
        .child("body")
        .ok_or_else(|| malformed("the Word document has no body"))?;
    let existing_rels = package.relationships(&main)?;
    let mut prefix = String::from("rIdEg");
    while existing_rels.iter().any(|rel| rel.id.starts_with(&prefix)) {
        prefix.push('x');
    }
    let mut body = Body {
        palette: &palette,
        assets,
        text_width_twips: text_width(body_element),
        relationships: Vec::new(),
        media: Vec::new(),
        charts: Vec::new(),
        lists: Vec::new(),
        footnote_ids: HashMap::new(),
        bookmarks: Vec::new(),
        findings: Vec::new(),
        next_drawing: max_attr(&root, "docPr", "id"),
        next_bookmark: max_attr(&root, "bookmarkStart", "id") + 1000,
        tables: 0,
        figures: 0,
        last_heading: 0,
        image_cache: HashMap::new(),
        bases: Bases {
            relationship_prefix: prefix,
            relationship: 1,
            list: package
                .related(&main, "numbering")?
                .into_iter()
                .next()
                .and_then(|name| package.xml(&name).ok().flatten())
                .map_or(0, |numbering| max_attr(&numbering, "num", "numId")),
            media: max_numbered(&package, "word/media/image"),
            chart: max_numbered(&package, "word/charts/chart"),
        },
    };
    let mut plan = Plan {
        before: HashMap::new(),
        after: HashMap::new(),
        removed: HashSet::new(),
        start: Vec::new(),
        end: Vec::new(),
    };
    let (mut inserted, mut deleted) = (0usize, 0usize);
    for operation in &operations {
        let mut render = |blocks: &[Block], body: &mut Body<'_>| -> Result<Vec<Node>> {
            inserted += blocks.len();
            let mut markup = String::new();
            for block in blocks {
                markup.push_str(&body.block(block)?);
            }
            parse_fragment(&markup)
        };
        match operation {
            Operation::Insert(position, blocks) => {
                let nodes = render(blocks, &mut body)?;
                match position {
                    Position::Start => plan.start.extend(nodes),
                    Position::End => plan.end.extend(nodes),
                    Position::Before(number) => {
                        plan.before.entry(*number).or_default().extend(nodes)
                    }
                    Position::After(number) => plan.after.entry(*number).or_default().extend(nodes),
                }
            }
            Operation::Swap(first, last, blocks) => {
                claim(&mut plan.removed, *first, *last)?;
                deleted += last - first + 1;
                let nodes = render(blocks, &mut body)?;
                plan.after.entry(*first).or_default().extend(nodes);
            }
            Operation::Delete(first, last) => {
                claim(&mut plan.removed, *first, *last)?;
                deleted += last - first + 1;
            }
            Operation::Replace { .. } | Operation::Properties(_) => {}
        }
    }
    if let Some(body_mut) = root.children.iter_mut().find_map(|node| match node {
        Node::Element(element) if element.local() == "body" => Some(element),
        _ => None,
    }) {
        rebuild(body_mut, plan);
    }
    ensure_namespace(
        &mut root,
        "r",
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    );
    ensure_namespace(
        &mut root,
        "wp",
        "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
    );
    package.set(&main, xml::document(&root).into_bytes());
    let folder = main
        .rsplit_once('/')
        .map_or("", |(folder, _)| folder)
        .to_string();
    let mut created: Vec<(String, &'static str, &'static str)> = Vec::new();
    if inserted > 0 {
        merge_styles(&mut package, &main, &palette, &mut created)?;
    }
    merge_numbering(&mut package, &main, &body.lists, &mut created)?;
    let mut overrides: Vec<(String, &'static str)> = Vec::new();
    for (name, image) in &body.media {
        package.set(name, image.bytes.clone());
    }
    for chart in &body.charts {
        let number = chart.number;
        let part = format!("{folder}/charts/chart{number}.xml");
        package.set(&part, chart.xml.clone().into_bytes());
        package.set(
            &format!("{folder}/charts/_rels/chart{number}.xml.rels"),
            format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/package" Target="../embeddings/Microsoft_Excel_Worksheet{number}.xlsx"/></Relationships>"#).into_bytes(),
        );
        package.set(
            &format!("{folder}/embeddings/Microsoft_Excel_Worksheet{number}.xlsx"),
            chart.workbook.clone(),
        );
        overrides.push((
            part,
            "application/vnd.openxmlformats-officedocument.drawingml.chart+xml",
        ));
    }
    let mut relations: Vec<(String, String, String, bool)> = body
        .relationships
        .iter()
        .map(|rel| {
            (
                rel.id.clone(),
                rel.kind.to_string(),
                rel.target.clone(),
                rel.external,
            )
        })
        .collect();
    for (index, (target, kind, content_type)) in created.iter().enumerate() {
        relations.push((
            format!("{}c{index}", body.bases.relationship_prefix),
            (*kind).to_string(),
            target.clone(),
            false,
        ));
        overrides.push((format!("{folder}/{target}"), content_type));
    }
    merge_relationships(&mut package, &main, &relations)?;
    if !overrides.is_empty() || !body.media.is_empty() {
        merge_content_types(&mut package, &overrides)?;
    }
    for operation in &operations {
        if let Operation::Properties(fields) = operation {
            set_properties(&mut package, fields)?;
            summary.push(String::from("properties updated"));
        }
    }
    if inserted > 0 {
        summary.push(format!("{} inserted", plural(inserted, "block", "blocks")));
    }
    if deleted > 0 {
        summary.push(format!("{} removed", plural(deleted, "block", "blocks")));
    }
    let findings: Vec<Finding> = body.findings;
    Ok(Written {
        bytes: package.to_bytes()?,
        summary: format!("Edited Word document: {}", summary.join(", ")),
        findings,
        units: operations.len(),
    })
}

#[cfg(test)]
#[path = "edit_tests.rs"]
mod tests;
