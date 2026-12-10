use std::io::{Cursor, Read};

use zip::ZipArchive;

use crate::error::{OfficeError, Result, malformed};
use crate::xml::{self, Element};

const MIB: u64 = 1024 * 1024;
const RATIO_FLOOR_BYTES: u64 = MIB;
const MAX_NAME_LEN: usize = 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    pub max_entries: usize,
    pub max_total_bytes: u64,
    pub max_entry_bytes: u64,
    pub max_ratio: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_entries: 10_000,
            max_total_bytes: 256 * MIB,
            max_entry_bytes: 128 * MIB,
            max_ratio: 200,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Relationship {
    pub id: String,
    pub kind: String,
    pub target: String,
    pub external: bool,
}

#[derive(Debug, Clone, Default)]
pub struct Package {
    parts: Vec<(String, Vec<u8>)>,
}

fn limit(detail: impl Into<String>) -> OfficeError {
    OfficeError::Limit(detail.into())
}

fn is_safe_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_NAME_LEN
        && !name.starts_with('/')
        && !name.contains(['\\', '\0', ':'])
        && name
            .split('/')
            .all(|segment| segment != ".." && segment != ".")
}

fn check_ratio(name: &str, size: u64, compressed: u64, limits: &Limits) -> Result<()> {
    if size <= RATIO_FLOOR_BYTES {
        return Ok(());
    }
    let ratio = size / compressed.max(1);
    if ratio > limits.max_ratio {
        return Err(limit(format!(
            "the part {name} expands {ratio} times, more than the {} allowed",
            limits.max_ratio
        )));
    }
    Ok(())
}

pub fn rels_path(part: &str) -> String {
    match part.rsplit_once('/') {
        Some((folder, file)) => format!("{folder}/_rels/{file}.rels"),
        None if part.is_empty() => String::from("_rels/.rels"),
        None => format!("_rels/{part}.rels"),
    }
}

pub fn resolve_target(source: &str, target: &str) -> String {
    if let Some(absolute) = target.strip_prefix('/') {
        return absolute.to_string();
    }
    let mut segments: Vec<&str> = match source.rsplit_once('/') {
        Some((folder, _)) => folder.split('/').collect(),
        None => Vec::new(),
    };
    for segment in target.split('/') {
        match segment {
            ".." => {
                segments.pop();
            }
            "." | "" => {}
            other => segments.push(other),
        }
    }
    segments.join("/")
}

fn kind_of(relationship_type: &str) -> String {
    relationship_type
        .rsplit_once('/')
        .map_or(relationship_type, |(_, tail)| tail)
        .to_string()
}

impl Package {
    pub fn open(bytes: &[u8]) -> Result<Self> {
        Self::open_with(bytes, &Limits::default())
    }

    pub fn open_with(bytes: &[u8], limits: &Limits) -> Result<Self> {
        let mut archive = ZipArchive::new(Cursor::new(bytes))
            .map_err(|_| malformed("it is not an Office Open XML package (zip)"))?;
        if archive.len() > limits.max_entries {
            return Err(limit(format!(
                "the package has {} entries, more than the {} allowed",
                archive.len(),
                limits.max_entries
            )));
        }
        let mut parts = Vec::with_capacity(archive.len());
        let mut total: u64 = 0;
        for index in 0..archive.len() {
            let mut file = archive.by_index(index).map_err(malformed)?;
            let name = file.name().map_err(malformed)?.into_owned();
            if name.ends_with('/') {
                continue;
            }
            if !is_safe_name(&name) {
                return Err(limit(format!("the part name {name:?} is not allowed")));
            }
            let declared = file.size();
            if declared > limits.max_entry_bytes {
                return Err(limit(format!("the part {name} is too large")));
            }
            check_ratio(&name, declared, file.compressed_size(), limits)?;
            let mut data = Vec::new();
            (&mut file)
                .take(limits.max_entry_bytes + 1)
                .read_to_end(&mut data)
                .map_err(malformed)?;
            let actual = data.len() as u64;
            if actual > limits.max_entry_bytes {
                return Err(limit(format!("the part {name} is too large")));
            }
            check_ratio(&name, actual, file.compressed_size(), limits)?;
            total += actual;
            if total > limits.max_total_bytes {
                return Err(limit(
                    "the package holds more data than the limit when unpacked",
                ));
            }
            parts.push((name, data));
        }
        Ok(Self { parts })
    }

    pub fn set(&mut self, name: &str, data: Vec<u8>) {
        let wanted = name.trim_start_matches('/');
        match self.parts.iter_mut().find(|(key, _)| key == wanted) {
            Some(slot) => slot.1 = data,
            None => self.parts.push((wanted.to_string(), data)),
        }
    }

    pub fn remove(&mut self, name: &str) {
        let wanted = name.trim_start_matches('/');
        self.parts.retain(|(key, _)| key != wanted);
    }

    pub fn to_bytes(&self) -> Result<Vec<u8>> {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (name, data) in &self.parts {
            writer
                .start_file(name.as_str(), options)
                .map_err(malformed)?;
            std::io::Write::write_all(&mut writer, data).map_err(malformed)?;
        }
        Ok(writer.finish().map_err(malformed)?.into_inner())
    }

    pub fn into_parts(self) -> Vec<(String, Vec<u8>)> {
        self.parts
    }

    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.parts.iter().map(|(name, _)| name.as_str())
    }

    pub fn part(&self, name: &str) -> Option<&[u8]> {
        let wanted = name.trim_start_matches('/');
        self.parts
            .iter()
            .find(|(key, _)| key == wanted)
            .map(|(_, data)| data.as_slice())
    }

    pub fn contains(&self, name: &str) -> bool {
        self.part(name).is_some()
    }

    pub fn xml(&self, name: &str) -> Result<Option<Element>> {
        let Some(data) = self.part(name) else {
            return Ok(None);
        };
        let text = std::str::from_utf8(data)
            .map_err(|_| malformed(format!("the part {name} is not UTF-8 XML")))?;
        xml::parse(text).map(Some)
    }

    pub fn relationships(&self, part: &str) -> Result<Vec<Relationship>> {
        let Some(root) = self.xml(&rels_path(part))? else {
            return Ok(Vec::new());
        };
        Ok(root
            .children_named("Relationship")
            .map(|rel| {
                let external = rel
                    .attr("TargetMode")
                    .is_some_and(|mode| mode.eq_ignore_ascii_case("external"));
                let raw = rel.attr("Target").unwrap_or_default();
                Relationship {
                    id: rel.attr("Id").unwrap_or_default().to_string(),
                    kind: kind_of(rel.attr("Type").unwrap_or_default()),
                    target: if external {
                        raw.to_string()
                    } else {
                        resolve_target(part, raw)
                    },
                    external,
                }
            })
            .collect())
    }

    pub fn related(&self, part: &str, kind: &str) -> Result<Vec<String>> {
        Ok(self
            .relationships(part)?
            .into_iter()
            .filter(|rel| !rel.external && rel.kind == kind)
            .map(|rel| rel.target)
            .collect())
    }

    pub fn main_part(&self) -> Result<String> {
        self.related("", "officeDocument")?
            .into_iter()
            .next()
            .ok_or_else(|| malformed("the package names no main document part"))
    }
}

#[cfg(test)]
#[path = "package_tests.rs"]
mod tests;
