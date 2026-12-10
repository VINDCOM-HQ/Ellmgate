use crate::error::Result;
use crate::package::Package;
use crate::xml::{self, Element, Node};

pub const GENERATED: &str = "Ellmgate.Generated";
pub const VERSION: &str = "Ellmgate.ProductVersion";

const PART: &str = "docProps/custom.xml";
const FORMAT_ID: &str = "{D5CDD505-2E9C-101B-9397-08002B2CF9AE}";
const CUSTOM_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/custom-properties";
const TYPES_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes";
const REL_TYPE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties";
const CONTENT_TYPE: &str = "application/vnd.openxmlformats-officedocument.custom-properties+xml";

fn property(pid: u32, name: &str, value: &str) -> Node {
    Node::Element(Element {
        name: String::from("property"),
        attrs: vec![
            (String::from("fmtid"), String::from(FORMAT_ID)),
            (String::from("pid"), pid.to_string()),
            (String::from("name"), name.to_string()),
        ],
        children: vec![Node::Element(Element {
            name: String::from("vt:lpwstr"),
            attrs: Vec::new(),
            children: vec![Node::Text(value.to_string())],
        })],
    })
}

fn element(name: &str, attrs: &[(&str, &str)]) -> Node {
    Node::Element(Element {
        name: name.to_string(),
        attrs: attrs
            .iter()
            .map(|(key, value)| (key.to_string(), value.to_string()))
            .collect(),
        children: Vec::new(),
    })
}

fn properties(package: &Package) -> Result<Element> {
    let mut root = match package.xml(PART)? {
        Some(root) => root,
        None => xml::parse(&format!(
            r#"<Properties xmlns="{CUSTOM_NS}" xmlns:vt="{TYPES_NS}"/>"#
        ))?,
    };
    if root.attr_q("xmlns:vt").is_none() {
        root.attrs
            .push((String::from("xmlns:vt"), String::from(TYPES_NS)));
    }
    root.children.retain(|node| {
        !matches!(node, Node::Element(child) if child.local() == "property" && matches!(child.attr("name"), Some(GENERATED | VERSION)))
    });
    let next = root
        .children_named("property")
        .filter_map(|child| child.attr("pid").and_then(|pid| pid.parse::<u32>().ok()))
        .max()
        .unwrap_or(1)
        + 1;
    root.children.push(property(next, GENERATED, "true"));
    root.children.push(property(
        next + 1,
        VERSION,
        ellmgate_product_version::current(),
    ));
    Ok(root)
}

fn link(package: &mut Package) -> Result<()> {
    if let Some(mut rels) = package.xml("_rels/.rels")? {
        let linked = rels
            .children_named("Relationship")
            .any(|rel| rel.attr("Type") == Some(REL_TYPE));
        if !linked {
            let used: Vec<String> = rels
                .children_named("Relationship")
                .filter_map(|rel| rel.attr("Id").map(str::to_string))
                .collect();
            let id = (1..)
                .map(|number| format!("rIdEllmgateCustom{number}"))
                .find(|candidate| !used.contains(candidate))
                .unwrap_or_default();
            rels.children.push(element(
                "Relationship",
                &[("Id", &id), ("Type", REL_TYPE), ("Target", PART)],
            ));
            package.set("_rels/.rels", xml::document(&rels).into_bytes());
        }
    }
    if let Some(mut types) = package.xml("[Content_Types].xml")? {
        let present = types
            .children_named("Override")
            .any(|item| item.attr("PartName") == Some("/docProps/custom.xml"));
        if !present {
            types.children.push(element(
                "Override",
                &[
                    ("PartName", "/docProps/custom.xml"),
                    ("ContentType", CONTENT_TYPE),
                ],
            ));
            package.set("[Content_Types].xml", xml::document(&types).into_bytes());
        }
    }
    Ok(())
}

pub fn stamp(bytes: &[u8]) -> Result<Vec<u8>> {
    let mut package = Package::open(bytes)?;
    let root = properties(&package)?;
    package.set(PART, xml::document(&root).into_bytes());
    link(&mut package)?;
    package.to_bytes()
}

pub fn stamp_pdf(bytes: &[u8]) -> Result<Vec<u8>> {
    let broken = |_| crate::error::OfficeError::Malformed(String::from("it is not a readable PDF"));
    let mut doc = lopdf::Document::load_mem(bytes).map_err(broken)?;
    let existing = doc
        .trailer
        .get(b"Info")
        .ok()
        .and_then(|info| info.as_reference().ok());
    let info_id = match existing {
        Some(id) => id,
        None => {
            let id = doc.add_object(lopdf::Dictionary::new());
            doc.trailer.set("Info", id);
            id
        }
    };
    let info = doc.get_dictionary_mut(info_id).map_err(broken)?;
    info.set(GENERATED, lopdf::Object::string_literal("true"));
    info.set(
        VERSION,
        lopdf::Object::string_literal(ellmgate_product_version::current()),
    );
    let mut out = Vec::new();
    doc.save_to(&mut out)
        .map_err(|error| crate::error::OfficeError::Malformed(error.to_string()))?;
    Ok(out)
}

#[cfg(test)]
#[path = "provenance_tests.rs"]
mod tests;
