use pulldown_cmark::{
    Alignment, BlockQuoteKind, CodeBlockKind, Event, Options, Parser, Tag, TagEnd,
};

use crate::flow::{Align, Block, Column, ListItem, ParaStyle, Run, TableLook, Tone};

#[derive(Debug, Clone, PartialEq)]
enum Kind {
    Paragraph,
    Heading(u8),
    Quote(Option<BlockQuoteKind>),
    Code(Option<String>),
    List(Option<u64>),
    Item,
    Footnote(String),
    Table(Vec<Alignment>),
    TableHead,
    TableRow,
    TableCell,
    Emphasis,
    Strong,
    Strike,
    Superscript,
    Subscript,
    Link(String),
    Image(String, String),
    Other,
}

#[derive(Debug, Clone, PartialEq)]
enum Node {
    Element(Kind, Vec<Node>),
    Text(String),
    Code(String),
    SoftBreak,
    HardBreak,
    Rule,
    FootnoteRef(String),
    Task(bool),
}

fn options() -> Options {
    Options::ENABLE_TABLES
        | Options::ENABLE_FOOTNOTES
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_GFM
        | Options::ENABLE_SUPERSCRIPT
        | Options::ENABLE_SUBSCRIPT
}

fn kind_of(tag: Tag<'_>) -> Kind {
    match tag {
        Tag::Paragraph => Kind::Paragraph,
        Tag::Heading { level, .. } => Kind::Heading(level as u8),
        Tag::BlockQuote(kind) => Kind::Quote(kind),
        Tag::CodeBlock(CodeBlockKind::Fenced(language)) => {
            Kind::Code(Some(language.to_string()).filter(|language| !language.is_empty()))
        }
        Tag::CodeBlock(CodeBlockKind::Indented) => Kind::Code(None),
        Tag::List(start) => Kind::List(start),
        Tag::Item => Kind::Item,
        Tag::FootnoteDefinition(label) => Kind::Footnote(label.to_string()),
        Tag::Table(alignments) => Kind::Table(alignments),
        Tag::TableHead => Kind::TableHead,
        Tag::TableRow => Kind::TableRow,
        Tag::TableCell => Kind::TableCell,
        Tag::Emphasis => Kind::Emphasis,
        Tag::Strong => Kind::Strong,
        Tag::Strikethrough => Kind::Strike,
        Tag::Superscript => Kind::Superscript,
        Tag::Subscript => Kind::Subscript,
        Tag::Link { dest_url, .. } => Kind::Link(dest_url.to_string()),
        Tag::Image {
            dest_url, title, ..
        } => Kind::Image(dest_url.to_string(), title.to_string()),
        _ => Kind::Other,
    }
}

fn tree(text: &str) -> Vec<Node> {
    let mut stack: Vec<(Kind, Vec<Node>)> = vec![(Kind::Other, Vec::new())];
    let push = |stack: &mut Vec<(Kind, Vec<Node>)>, node: Node| {
        if let Some((_, children)) = stack.last_mut() {
            children.push(node);
        }
    };
    for event in Parser::new_ext(text, options()) {
        match event {
            Event::Start(tag) => stack.push((kind_of(tag), Vec::new())),
            Event::End(TagEnd::HtmlBlock) => {}
            Event::End(_) => {
                if stack.len() > 1
                    && let Some((kind, children)) = stack.pop()
                {
                    push(&mut stack, Node::Element(kind, children));
                }
            }
            Event::Text(text) | Event::Html(text) | Event::InlineHtml(text) => {
                push(&mut stack, Node::Text(text.to_string()));
            }
            Event::Code(code) | Event::InlineMath(code) | Event::DisplayMath(code) => {
                push(&mut stack, Node::Code(code.to_string()));
            }
            Event::SoftBreak => push(&mut stack, Node::SoftBreak),
            Event::HardBreak => push(&mut stack, Node::HardBreak),
            Event::Rule => push(&mut stack, Node::Rule),
            Event::FootnoteReference(label) => {
                push(&mut stack, Node::FootnoteRef(label.to_string()))
            }
            Event::TaskListMarker(done) => push(&mut stack, Node::Task(done)),
        }
    }
    stack
        .into_iter()
        .next()
        .map(|(_, nodes)| nodes)
        .unwrap_or_default()
}

#[derive(Clone, Default)]
struct Marks {
    bold: bool,
    italic: bool,
    strike: bool,
    superscript: bool,
    subscript: bool,
    link: Option<String>,
}

fn styled(text: String, marks: &Marks, code: bool) -> Run {
    Run {
        text,
        bold: marks.bold,
        italic: marks.italic,
        code,
        strike: marks.strike,
        superscript: marks.superscript,
        subscript: marks.subscript,
        link: marks.link.clone(),
        footnote: None,
        line_break: false,
    }
}

fn collect_runs(nodes: &[Node], marks: &Marks, out: &mut Vec<Run>) {
    for node in nodes {
        match node {
            Node::Text(text) => out.push(styled(text.clone(), marks, false)),
            Node::Code(code) => out.push(styled(code.clone(), marks, true)),
            Node::SoftBreak => out.push(styled(String::from(" "), marks, false)),
            Node::HardBreak => out.push(Run {
                line_break: true,
                ..Run::default()
            }),
            Node::FootnoteRef(label) => out.push(Run {
                footnote: Some(label.clone()),
                ..Run::default()
            }),
            Node::Element(kind, children) => {
                let mut inner = marks.clone();
                match kind {
                    Kind::Emphasis => inner.italic = true,
                    Kind::Strong => inner.bold = true,
                    Kind::Strike => inner.strike = true,
                    Kind::Superscript => inner.superscript = true,
                    Kind::Subscript => inner.subscript = true,
                    Kind::Link(url) => inner.link = Some(url.clone()),
                    _ => {}
                }
                collect_runs(children, &inner, out);
            }
            Node::Rule | Node::Task(_) => {}
        }
    }
}

fn merge(runs: Vec<Run>) -> Vec<Run> {
    let mut merged: Vec<Run> = Vec::with_capacity(runs.len());
    for run in runs {
        if let Some(last) = merged.last_mut()
            && !run.line_break
            && !last.line_break
            && run.footnote.is_none()
            && last.footnote.is_none()
            && last.bold == run.bold
            && last.italic == run.italic
            && last.code == run.code
            && last.strike == run.strike
            && last.superscript == run.superscript
            && last.subscript == run.subscript
            && last.link == run.link
        {
            last.text.push_str(&run.text);
            continue;
        }
        merged.push(run);
    }
    merged
}

fn runs_of(nodes: &[Node]) -> Vec<Run> {
    let mut out = Vec::new();
    collect_runs(nodes, &Marks::default(), &mut out);
    merge(out)
}

fn plain_text(nodes: &[Node]) -> String {
    runs_of(nodes).into_iter().map(|run| run.text).collect()
}

fn lone_image(children: &[Node]) -> Option<Block> {
    let meaningful: Vec<&Node> = children
        .iter()
        .filter(|node| !matches!(node, Node::Text(text) if text.trim().is_empty()))
        .collect();
    match meaningful.as_slice() {
        [Node::Element(Kind::Image(url, title), alt)] => Some(Block::Image {
            path: url.clone(),
            alt: plain_text(alt),
            width: None,
            caption: Some(title.clone()).filter(|title| !title.is_empty()),
            align: Align::Centre,
        }),
        _ => None,
    }
}

fn align_of(alignment: &Alignment) -> Option<Align> {
    match alignment {
        Alignment::None => None,
        Alignment::Left => Some(Align::Left),
        Alignment::Center => Some(Align::Centre),
        Alignment::Right => Some(Align::Right),
    }
}

fn table_block(alignments: &[Alignment], children: &[Node]) -> Block {
    let cells_of = |row: &[Node]| -> Vec<Vec<Run>> {
        row.iter()
            .filter_map(|cell| match cell {
                Node::Element(Kind::TableCell, content) => Some(runs_of(content)),
                _ => None,
            })
            .collect()
    };
    let mut columns: Vec<Column> = Vec::new();
    let mut rows = Vec::new();
    for child in children {
        match child {
            Node::Element(Kind::TableHead, head) => {
                let header = if head
                    .iter()
                    .any(|node| matches!(node, Node::Element(Kind::TableRow, _)))
                {
                    head.iter()
                        .find_map(|node| match node {
                            Node::Element(Kind::TableRow, row) => Some(cells_of(row)),
                            _ => None,
                        })
                        .unwrap_or_default()
                } else {
                    cells_of(head)
                };
                columns = header
                    .into_iter()
                    .enumerate()
                    .map(|(index, header)| Column {
                        header,
                        align: alignments.get(index).and_then(align_of),
                        width: None,
                    })
                    .collect();
            }
            Node::Element(Kind::TableRow, row) => rows.push(cells_of(row)),
            _ => {}
        }
    }
    Block::Table {
        has_header: !columns.is_empty(),
        columns,
        rows,
        caption: None,
        look: TableLook::Striped,
    }
}

fn list_block(
    start: Option<u64>,
    children: &[Node],
    footnotes: &mut Vec<(String, Vec<Run>)>,
) -> Block {
    let items = children
        .iter()
        .filter_map(|child| match child {
            Node::Element(Kind::Item, content) => Some(content),
            _ => None,
        })
        .map(|content| {
            let mut inline = Vec::new();
            let mut nested = Vec::new();
            let mut checked = None;
            for node in content {
                match node {
                    Node::Task(done) => checked = Some(*done),
                    Node::Element(Kind::Paragraph, paragraph) => {
                        if !inline.is_empty() {
                            inline.push(Node::HardBreak);
                        }
                        inline.extend(paragraph.iter().cloned());
                    }
                    Node::Element(Kind::List(_), _)
                    | Node::Element(Kind::Code(_), _)
                    | Node::Element(Kind::Quote(_), _)
                    | Node::Element(Kind::Table(_), _) => {
                        nested.extend(blocks_of(std::slice::from_ref(node), footnotes));
                    }
                    other => inline.push(other.clone()),
                }
            }
            ListItem {
                runs: runs_of(&inline),
                checked,
                children: nested,
            }
        })
        .collect();
    Block::List {
        ordered: start.is_some(),
        start: start
            .and_then(|start| u32::try_from(start).ok())
            .unwrap_or(1),
        items,
    }
}

fn quote_block(kind: &Option<BlockQuoteKind>, children: &[Node]) -> Block {
    let mut inline = Vec::new();
    for node in children {
        if let Node::Element(Kind::Paragraph, paragraph) = node {
            if !inline.is_empty() {
                inline.push(Node::HardBreak);
            }
            inline.extend(paragraph.iter().cloned());
        }
    }
    let runs = runs_of(&inline);
    let tone = match kind {
        Some(BlockQuoteKind::Note) => Some(Tone::Note),
        Some(BlockQuoteKind::Tip) => Some(Tone::Success),
        Some(BlockQuoteKind::Important) => Some(Tone::Info),
        Some(BlockQuoteKind::Warning) | Some(BlockQuoteKind::Caution) => Some(Tone::Warning),
        None => None,
    };
    match tone {
        Some(tone) => Block::Callout {
            tone,
            title: None,
            runs,
        },
        None => Block::Quote {
            runs,
            attribution: None,
        },
    }
}

fn blocks_of(nodes: &[Node], footnotes: &mut Vec<(String, Vec<Run>)>) -> Vec<Block> {
    let mut blocks = Vec::new();
    for node in nodes {
        match node {
            Node::Element(Kind::Paragraph, children) => match lone_image(children) {
                Some(image) => blocks.push(image),
                None => blocks.push(Block::Paragraph {
                    runs: runs_of(children),
                    style: ParaStyle::Normal,
                    align: None,
                }),
            },
            Node::Element(Kind::Heading(level), children) => blocks.push(Block::Heading {
                level: (*level).clamp(1, 6),
                runs: runs_of(children),
            }),
            Node::Element(Kind::Quote(kind), children) => blocks.push(quote_block(kind, children)),
            Node::Element(Kind::Code(language), children) => blocks.push(Block::Code {
                text: plain_text(children),
                language: language.clone(),
            }),
            Node::Element(Kind::List(start), children) => {
                blocks.push(list_block(*start, children, footnotes))
            }
            Node::Element(Kind::Table(alignments), children) => {
                blocks.push(table_block(alignments, children))
            }
            Node::Element(Kind::Footnote(label), children) => {
                let mut inline = Vec::new();
                for child in children {
                    match child {
                        Node::Element(Kind::Paragraph, paragraph) => {
                            inline.extend(paragraph.iter().cloned())
                        }
                        other => inline.push(other.clone()),
                    }
                }
                footnotes.push((label.clone(), runs_of(&inline)));
            }
            Node::Rule => blocks.push(Block::Rule),
            Node::Text(text) if !text.trim().is_empty() => blocks.push(Block::Paragraph {
                runs: vec![Run::plain(text.clone())],
                style: ParaStyle::Normal,
                align: None,
            }),
            Node::Element(Kind::Other, children) => blocks.extend(blocks_of(children, footnotes)),
            _ => {}
        }
    }
    blocks
}

pub(crate) fn markdown_blocks(text: &str, footnotes: &mut Vec<(String, Vec<Run>)>) -> Vec<Block> {
    blocks_of(&tree(text), footnotes)
}

fn escape_line_start(line: &str) -> String {
    let indent = line.len() - line.trim_start().len();
    let (lead, rest) = line.split_at(indent);
    let digits = rest.chars().take_while(char::is_ascii_digit).count();
    let mut chars = rest.chars();
    let first = chars.next();
    let second = chars.next();
    let escaped = if digits > 0 && matches!(rest[digits..].chars().next(), Some('.' | ')')) {
        format!("{}\\{}", &rest[..digits], &rest[digits..])
    } else if (matches!(first, Some('-' | '+' | '*')) && matches!(second, Some(' ' | '\t') | None))
        || matches!(first, Some('#' | '>' | '=' | '|' | '`' | '~'))
    {
        format!("\\{rest}")
    } else {
        rest.to_string()
    };
    if indent >= 4 {
        escaped
    } else {
        format!("{lead}{escaped}")
    }
}

pub(crate) fn inline_runs(text: &str) -> Vec<Run> {
    let guarded: Vec<String> = text.split('\n').map(escape_line_start).collect();
    let nodes = tree(&guarded.join("\n"));
    let mut inline = Vec::new();
    for node in &nodes {
        match node {
            Node::Element(Kind::Paragraph, children)
            | Node::Element(Kind::Heading(_), children) => {
                if !inline.is_empty() {
                    inline.push(Node::HardBreak);
                }
                inline.extend(children.iter().cloned());
            }
            other => inline.push(other.clone()),
        }
    }
    let runs = runs_of(&inline);
    if runs.is_empty() && !text.is_empty() {
        return vec![Run::plain(text)];
    }
    runs
}
