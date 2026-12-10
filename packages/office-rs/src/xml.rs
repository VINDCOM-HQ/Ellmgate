use quick_xml::events::{BytesRef, BytesStart, Event};
use quick_xml::{Reader, XmlVersion};

use crate::error::{OfficeError, Result, malformed};

const MAX_DEPTH: usize = 512;
const MAX_NODES: usize = 4_000_000;

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Element {
    pub name: String,
    pub attrs: Vec<(String, String)>,
    pub children: Vec<Node>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Node {
    Element(Element),
    Text(String),
}

pub fn local_part(name: &str) -> &str {
    name.rsplit_once(':').map_or(name, |(_, local)| local)
}

impl Element {
    pub fn local(&self) -> &str {
        local_part(&self.name)
    }

    pub fn attr(&self, local: &str) -> Option<&str> {
        self.attrs
            .iter()
            .filter(|(key, _)| !key.starts_with("xmlns"))
            .find(|(key, _)| local_part(key) == local)
            .map(|(_, value)| value.as_str())
    }

    pub fn attr_q(&self, qualified: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(key, _)| key == qualified)
            .map(|(_, value)| value.as_str())
    }

    pub fn elements(&self) -> impl Iterator<Item = &Element> {
        self.children.iter().filter_map(|node| match node {
            Node::Element(element) => Some(element),
            Node::Text(_) => None,
        })
    }

    pub fn children_named<'a>(&'a self, local: &'a str) -> impl Iterator<Item = &'a Element> + 'a {
        self.elements()
            .filter(move |element| element.local() == local)
    }

    pub fn child(&self, local: &str) -> Option<&Element> {
        self.elements().find(|element| element.local() == local)
    }

    pub fn descendants(&self, local: &str) -> Vec<&Element> {
        let mut found = Vec::new();
        collect_descendants(self, local, &mut found);
        found
    }

    pub fn text(&self) -> String {
        let mut out = String::new();
        collect_text(self, &mut out);
        out
    }
}

fn collect_descendants<'a>(element: &'a Element, local: &str, found: &mut Vec<&'a Element>) {
    for child in element.elements() {
        if child.local() == local {
            found.push(child);
        }
        collect_descendants(child, local, found);
    }
}

fn collect_text(element: &Element, out: &mut String) {
    for node in &element.children {
        match node {
            Node::Text(text) => out.push_str(text),
            Node::Element(child) => collect_text(child, out),
        }
    }
}

pub fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            other => out.push(other),
        }
    }
    out
}

fn escape_text(text: &str, out: &mut String) {
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            other => out.push(other),
        }
    }
}

fn write_element(element: &Element, out: &mut String) {
    out.push('<');
    out.push_str(&element.name);
    for (key, value) in &element.attrs {
        out.push(' ');
        out.push_str(key);
        out.push_str("=\"");
        out.push_str(&escape(value));
        out.push('"');
    }
    if element.children.is_empty() {
        out.push_str("/>");
        return;
    }
    out.push('>');
    for node in &element.children {
        match node {
            Node::Element(child) => write_element(child, out),
            Node::Text(text) => escape_text(text, out),
        }
    }
    out.push_str("</");
    out.push_str(&element.name);
    out.push('>');
}

pub fn serialise(element: &Element) -> String {
    let mut out = String::new();
    write_element(element, &mut out);
    out
}

pub fn document(element: &Element) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n{}",
        serialise(element)
    )
}

fn start_element(start: &BytesStart<'_>) -> Result<Element> {
    let name = start.name().as_ref().to_string();
    let mut attrs = Vec::new();
    for attribute in start.attributes() {
        let attribute = attribute.map_err(malformed)?;
        let key = attribute.key.as_ref().to_string();
        let value = attribute
            .normalized_value(XmlVersion::Implicit1_0)
            .map_err(malformed)?
            .into_owned();
        attrs.push((key, value));
    }
    Ok(Element {
        name,
        attrs,
        children: Vec::new(),
    })
}

fn resolve_reference(reference: &BytesRef<'_>) -> Result<String> {
    if let Some(ch) = reference.resolve_char_ref().map_err(malformed)? {
        return Ok(ch.to_string());
    }
    let name = reference.clone().into_inner();
    match name.as_ref() {
        "amp" => Ok(String::from("&")),
        "lt" => Ok(String::from("<")),
        "gt" => Ok(String::from(">")),
        "quot" => Ok(String::from("\"")),
        "apos" => Ok(String::from("'")),
        other => Err(malformed(format!("unknown entity &{other};"))),
    }
}

struct Builder {
    stack: Vec<Element>,
    root: Option<Element>,
    nodes: usize,
}

impl Builder {
    fn count(&mut self) -> Result<()> {
        self.nodes += 1;
        if self.nodes > MAX_NODES {
            return Err(OfficeError::Limit(String::from(
                "the XML part has too many nodes",
            )));
        }
        Ok(())
    }

    fn open(&mut self, element: Element) -> Result<()> {
        self.count()?;
        if self.stack.len() >= MAX_DEPTH {
            return Err(OfficeError::Limit(String::from(
                "the XML part is nested too deeply",
            )));
        }
        self.stack.push(element);
        Ok(())
    }

    fn attach(&mut self, element: Element) {
        match self.stack.last_mut() {
            Some(parent) => parent.children.push(Node::Element(element)),
            None => {
                if self.root.is_none() {
                    self.root = Some(element);
                }
            }
        }
    }

    fn close(&mut self) -> Result<()> {
        let element = self
            .stack
            .pop()
            .ok_or_else(|| malformed("an end tag has no start tag"))?;
        self.attach(element);
        Ok(())
    }

    fn text(&mut self, text: &str) -> Result<()> {
        let Some(parent) = self.stack.last_mut() else {
            return Ok(());
        };
        if let Some(Node::Text(existing)) = parent.children.last_mut() {
            existing.push_str(text);
            return Ok(());
        }
        parent.children.push(Node::Text(text.to_string()));
        self.count()
    }
}

pub fn parse(xml: &str) -> Result<Element> {
    let xml = xml.strip_prefix('\u{feff}').unwrap_or(xml);
    let mut reader = Reader::from_str(xml);
    let mut builder = Builder {
        stack: Vec::new(),
        root: None,
        nodes: 0,
    };
    loop {
        match reader.read_event().map_err(malformed)? {
            Event::Start(start) => builder.open(start_element(&start)?)?,
            Event::Empty(start) => {
                builder.count()?;
                let element = start_element(&start)?;
                builder.attach(element);
            }
            Event::End(_) => builder.close()?,
            Event::Text(text) => builder.text(&text.xml10_content())?,
            Event::CData(data) => builder.text(&data.into_inner())?,
            Event::GeneralRef(reference) => builder.text(&resolve_reference(&reference)?)?,
            Event::DocType(_) => {
                return Err(malformed("documents that declare a DTD are not read"));
            }
            Event::Eof => break,
            Event::Decl(_) | Event::PI(_) | Event::Comment(_) => {}
        }
    }
    if !builder.stack.is_empty() {
        return Err(malformed("an element is not closed"));
    }
    builder
        .root
        .ok_or_else(|| malformed("the XML part has no root element"))
}

#[cfg(test)]
#[path = "xml_tests.rs"]
mod tests;
