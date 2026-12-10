use std::path::{Path, PathBuf};

use serde_json::Value;

use super::{ToolContext, path_guard};

pub type ExternalRequest = (String, Vec<String>, Vec<String>);

#[derive(Debug, Clone, PartialEq)]
pub struct ExternalCheck {
    pub request: Option<ExternalRequest>,
    pub args: Value,
}

#[derive(Clone, Copy)]
enum TargetKind {
    Directory,
    File,
}

const PATCH_MARKERS: [&str; 4] = [
    "*** Add File:",
    "*** Update File:",
    "*** Delete File:",
    "*** Move to:",
];

struct Collector<'a> {
    ctx: &'a ToolContext,
    patterns: Vec<String>,
}

impl Collector<'_> {
    fn check(&mut self, raw: &str, kind: TargetKind) -> Result<PathBuf, String> {
        let target = path_guard::resolve_from(&self.ctx.cwd, raw)?;
        let scope = match kind {
            TargetKind::Directory if !target.is_file() => target.clone(),
            _ => target
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| target.clone()),
        };
        if !path_guard::is_inside(&scope, &[&self.ctx.worktree, &self.ctx.directory]) {
            let pattern = format!(
                "{}/*",
                scope
                    .to_string_lossy()
                    .replace('\\', "/")
                    .trim_end_matches('/')
            );
            if !self.patterns.contains(&pattern) {
                self.patterns.push(pattern);
            }
        }
        Ok(target)
    }

    fn rewrite_field(
        &mut self,
        args: &mut Value,
        field: &str,
        kind: TargetKind,
    ) -> Result<(), String> {
        let Some(raw) = args
            .get(field)
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
        else {
            return Ok(());
        };
        let target = self.check(&raw, kind)?;
        if let Value::Object(map) = args {
            map.insert(
                field.to_string(),
                Value::String(target.to_string_lossy().into_owned()),
            );
        }
        Ok(())
    }

    fn rewrite_patch(&mut self, args: &mut Value) -> Result<(), String> {
        let Some(text) = args
            .get("patchText")
            .and_then(Value::as_str)
            .map(str::to_string)
        else {
            return Ok(());
        };
        let mut lines = Vec::new();
        for line in text.split('\n') {
            let marker = PATCH_MARKERS
                .iter()
                .find(|marker| line.starts_with(**marker));
            match marker {
                Some(marker) => {
                    let raw = line[marker.len()..].trim();
                    let target = self.check(raw, TargetKind::File)?;
                    lines.push(format!("{marker} {}", target.to_string_lossy()));
                }
                None => lines.push(line.to_string()),
            }
        }
        if let Value::Object(map) = args {
            map.insert(String::from("patchText"), Value::String(lines.join("\n")));
        }
        Ok(())
    }

    fn check_office_references(&mut self, args: &Value) -> Result<(), String> {
        let Some(spec) = args.get("spec") else {
            return Ok(());
        };
        let Some(format) = spec
            .get("format")
            .and_then(Value::as_str)
            .and_then(ellmgate_office::Format::from_extension)
        else {
            return Ok(());
        };
        for reference in ellmgate_office::referenced_files(format, spec) {
            self.check(&reference, TargetKind::File)?;
        }
        Ok(())
    }

    fn rewrite_merge_files(&mut self, args: &mut Value) -> Result<(), String> {
        let Some(operations) = args
            .get_mut("spec")
            .and_then(|spec| spec.get_mut("operations"))
            .and_then(Value::as_array_mut)
        else {
            return Ok(());
        };
        for operation in operations {
            let Some(files) = operation.get_mut("files").and_then(Value::as_array_mut) else {
                continue;
            };
            for file in files {
                if let Some(raw) = file.as_str().map(str::to_string) {
                    let target = self.check(&raw, TargetKind::File)?;
                    *file = Value::String(target.to_string_lossy().into_owned());
                }
            }
        }
        Ok(())
    }
}

pub fn external_directory_check(
    name: &str,
    args: &Value,
    ctx: &ToolContext,
) -> Result<ExternalCheck, String> {
    let mut rewritten = args.clone();
    let mut collector = Collector {
        ctx,
        patterns: Vec::new(),
    };
    match name {
        "grep" | "glob" | "list" => {
            collector.rewrite_field(&mut rewritten, "path", TargetKind::Directory)?
        }
        "bash" => collector.rewrite_field(&mut rewritten, "workdir", TargetKind::Directory)?,
        "read" | "write" | "edit" => {
            collector.rewrite_field(&mut rewritten, "filePath", TargetKind::File)?
        }
        "office_write" => {
            collector.rewrite_field(&mut rewritten, "filePath", TargetKind::File)?;
            collector.rewrite_merge_files(&mut rewritten)?;
            collector.check_office_references(&rewritten)?;
        }
        "apply_patch" => collector.rewrite_patch(&mut rewritten)?,
        _ => {}
    }
    let request = (!collector.patterns.is_empty()).then(|| {
        (
            String::from("external_directory"),
            collector.patterns.clone(),
            collector.patterns,
        )
    });
    Ok(ExternalCheck {
        request,
        args: rewritten,
    })
}

pub fn external_directory_request(
    name: &str,
    args: &Value,
    ctx: &ToolContext,
) -> Result<Option<ExternalRequest>, String> {
    external_directory_check(name, args, ctx).map(|check| check.request)
}
