use std::path::Path;
use std::time::{Duration, Instant};

use serde::Serialize;
use tree_sitter::{Language, Node, ParseOptions, Parser};

const MAX_TAGS_PER_FILE: usize = 512;
const MAX_NODES_PER_FILE: usize = 100_000;
const PARSE_DEADLINE: Duration = Duration::from_millis(200);

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub(super) struct Tag {
    pub kind: &'static str,
    pub name: String,
    pub line: usize,
}

fn grammar(path: &Path) -> Option<Language> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "bash" | "sh" => tree_sitter_bash::LANGUAGE.into(),
        "c" | "h" => tree_sitter_c::LANGUAGE.into(),
        "cc" | "cpp" | "cxx" | "hh" | "hpp" | "hxx" => tree_sitter_cpp::LANGUAGE.into(),
        "cs" => tree_sitter_c_sharp::LANGUAGE.into(),
        "go" => tree_sitter_go::LANGUAGE.into(),
        "java" => tree_sitter_java::LANGUAGE.into(),
        "js" | "jsx" | "cjs" | "mjs" => tree_sitter_javascript::LANGUAGE.into(),
        "php" => tree_sitter_php::LANGUAGE_PHP.into(),
        "py" | "pyi" => tree_sitter_python::LANGUAGE.into(),
        "rb" => tree_sitter_ruby::LANGUAGE.into(),
        "rs" => tree_sitter_rust::LANGUAGE.into(),
        "ts" | "mts" | "cts" => tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
        "tsx" => tree_sitter_typescript::LANGUAGE_TSX.into(),
        _ => return None,
    })
}

pub(super) fn supports(path: &Path) -> bool {
    grammar(path).is_some()
}

fn tag_target(node: Node<'_>) -> Option<(&'static str, Node<'_>)> {
    let kind = match node.kind() {
        "class"
        | "class_declaration"
        | "class_definition"
        | "interface_declaration"
        | "enum_declaration"
        | "enum_item"
        | "struct_item"
        | "struct_declaration"
        | "struct_specifier"
        | "record_declaration"
        | "trait_item"
        | "trait_declaration"
        | "type_alias_declaration"
        | "type_item"
        | "type_spec"
        | "module"
        | "mod_item" => "type",
        "constructor_declaration"
        | "function"
        | "function_declaration"
        | "function_definition"
        | "function_item"
        | "generator_function_declaration"
        | "local_function_statement"
        | "method"
        | "method_declaration"
        | "method_definition"
        | "singleton_method" => "function",
        "import_declaration"
        | "import_from_statement"
        | "import_spec"
        | "import_statement"
        | "namespace_use_clause"
        | "preproc_include"
        | "use_declaration"
        | "using_directive" => "import",
        _ => return None,
    };
    let value = if kind == "import" {
        ["source", "path", "argument", "module_name", "name"]
            .into_iter()
            .find_map(|field| node.child_by_field_name(field))
            .or_else(|| node.named_child(0))
    } else {
        node.child_by_field_name("name").or_else(|| {
            let decl = node.child_by_field_name("declarator")?;
            decl.child_by_field_name("declarator").or(Some(decl))
        })
    }?;
    Some((kind, value))
}

fn tag(node: Node<'_>, source: &[u8]) -> Option<Tag> {
    let (kind, target) = tag_target(node)?;
    let name = target
        .utf8_text(source)
        .ok()?
        .trim_matches(['"', '\'', '\u{60}']);
    if name.is_empty()
        || name.len() > 144
        || !name
            .chars()
            .all(|ch| ch.is_alphanumeric() || "_./:@$#-+\\~".contains(ch))
    {
        return None;
    }
    Some(Tag {
        kind,
        name: name.to_owned(),
        line: node.start_position().row + 1,
    })
}

pub(super) fn extract(path: &Path, source: &[u8]) -> Option<Vec<Tag>> {
    let grammar = grammar(path)?;
    let mut parser = Parser::new();
    parser.set_language(&grammar).ok()?;
    let deadline = Instant::now() + PARSE_DEADLINE;
    let mut timeout = |_: &tree_sitter::ParseState| Instant::now() >= deadline;
    let tree = parser.parse_with_options(
        &mut |offset, _| source.get(offset..).unwrap_or_default(),
        None,
        Some(ParseOptions::new().progress_callback(&mut timeout)),
    )?;
    let mut nodes = vec![tree.root_node()];
    let mut tags = Vec::new();
    let mut visited = 0;
    while let Some(node) = nodes.pop() {
        visited += 1;
        if tags.len() == MAX_TAGS_PER_FILE
            || visited == MAX_NODES_PER_FILE
            || Instant::now() >= deadline
        {
            return None;
        }
        if let Some(found) = tag(node, source) {
            tags.push(found);
        }
        if node.named_child_count() > MAX_NODES_PER_FILE.saturating_sub(nodes.len()) {
            return None;
        }
        let mut cursor = node.walk();
        nodes.extend(node.named_children(&mut cursor));
    }
    tags.sort_unstable_by(|left, right| {
        (left.line, left.kind, &left.name).cmp(&(right.line, right.kind, &right.name))
    });
    tags.dedup();
    Some(tags)
}
