mod docx;
mod pptx;
pub mod theme;
mod xlsx;

use std::fmt;

use serde::de::DeserializeOwned;
use serde_json::Value;

use crate::assets::Assets;
use crate::error::{OfficeError, Result};
use crate::format::Format;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Finding {
    pub at: String,
    pub message: String,
}

impl Finding {
    pub(crate) fn new(at: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            at: at.into(),
            message: message.into(),
        }
    }
}

impl fmt::Display for Finding {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.at, self.message)
    }
}

#[derive(Debug, Clone)]
pub struct Written {
    pub bytes: Vec<u8>,
    pub summary: String,
    pub findings: Vec<Finding>,
    pub units: usize,
}

fn stamped(written: Result<Written>) -> Result<Written> {
    let written = written?;
    Ok(Written {
        bytes: crate::provenance::stamp(&written.bytes)?,
        ..written
    })
}

pub fn create(format: Format, spec: &Value, assets: &dyn Assets) -> Result<Written> {
    stamped(create_unstamped(format, spec, assets))
}

fn create_unstamped(format: Format, spec: &Value, assets: &dyn Assets) -> Result<Written> {
    match format {
        Format::Xlsx => xlsx::create(spec),
        Format::Docx => docx::create(spec, assets),
        Format::Pptx => pptx::create(spec, assets),
        other => Err(OfficeError::Unsupported(format!(
            "creating a {} with this library is not available yet",
            other.label()
        ))),
    }
}

pub fn edit(format: Format, bytes: &[u8], spec: &Value, assets: &dyn Assets) -> Result<Written> {
    match format {
        Format::Docx => stamped(docx::edit(bytes, spec, assets)),
        other => Err(OfficeError::Unsupported(format!(
            "editing a {} with this library is not available yet",
            other.label()
        ))),
    }
}

fn image_paths(blocks: &[crate::flow::Block], found: &mut Vec<String>) {
    for block in blocks {
        match block {
            crate::flow::Block::Image { path, .. } => {
                if !found.contains(path) {
                    found.push(path.clone());
                }
            }
            crate::flow::Block::List { items, .. } => {
                for item in items {
                    image_paths(&item.children, found);
                }
            }
            _ => {}
        }
    }
}

pub fn referenced_files(format: Format, spec: &Value) -> Vec<String> {
    match format {
        Format::Docx | Format::Pdf => crate::flow::parse_document(spec)
            .map(|document| {
                let mut found = Vec::new();
                image_paths(&document.blocks, &mut found);
                found
            })
            .unwrap_or_default(),
        Format::Pptx => pptx::referenced(spec),
        Format::Xlsx => Vec::new(),
    }
}

pub(crate) fn parse_spec<T: DeserializeOwned>(spec: &Value) -> Result<T> {
    serde_path_to_error::deserialize(spec).map_err(|error| {
        let path = error.path().to_string();
        let inner = error.into_inner();
        if path == "." {
            OfficeError::Invalid(format!("spec: {inner}"))
        } else {
            OfficeError::Invalid(format!("spec.{path}: {inner}"))
        }
    })
}

pub(crate) fn invalid(message: impl Into<String>) -> OfficeError {
    OfficeError::Invalid(message.into())
}

pub(crate) fn plural(count: usize, one: &str, many: &str) -> String {
    if count == 1 {
        format!("1 {one}")
    } else {
        format!("{count} {many}")
    }
}
