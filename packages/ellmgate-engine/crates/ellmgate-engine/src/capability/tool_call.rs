use serde_json::Value;

use super::{Capability, CapabilitySet};
use crate::patch::FileOp;
use crate::shell_parser::Intent;
use crate::tools::{ToolContext, edit_pattern, resolve_path};

pub(crate) const EVERY_SEARCH: &str = "";

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ToolEffects {
    pub capabilities: CapabilitySet,
    pub targets: Vec<String>,
    pub intents: Vec<Intent>,
}

impl ToolEffects {
    fn write(&mut self, path: String) {
        self.capabilities.insert(Capability::FileWrite);
        self.target(&path);
        self.intents.push(Intent::Write { path });
    }

    fn delete(&mut self, path: String) {
        self.capabilities.insert(Capability::FileDelete);
        self.target(&path);
        self.intents.push(Intent::Delete {
            path,
            recursive: false,
            force: false,
        });
    }

    fn target(&mut self, path: &str) {
        if !self.targets.iter().any(|existing| existing == path) {
            self.targets.push(path.to_string());
        }
    }
}

fn text<'a>(args: &'a Value, field: &str) -> Option<&'a str> {
    args.get(field).and_then(Value::as_str)
}

fn patch_effects(ctx: &ToolContext, patch_text: &str) -> Option<ToolEffects> {
    let operations = crate::patch::parse_document(patch_text).ok()?;
    let mut effects = ToolEffects::default();
    for operation in &operations {
        match operation {
            FileOp::Create { path, .. } => effects.write(edit_pattern(ctx, path)),
            FileOp::Remove { path } => effects.delete(edit_pattern(ctx, path)),
            FileOp::Modify {
                path,
                rename_to: Some(destination),
                ..
            } => {
                effects.write(edit_pattern(ctx, destination));
                effects.delete(edit_pattern(ctx, path));
            }
            FileOp::Modify { path, .. } => effects.write(edit_pattern(ctx, path)),
        }
    }
    Some(effects)
}

pub fn tool_effects(name: &str, args: &Value, ctx: &ToolContext) -> Option<ToolEffects> {
    match name {
        crate::tools::session_view::NAME => Some(ToolEffects::default()),
        "write" | "edit" => {
            let mut effects = ToolEffects::default();
            effects.write(edit_pattern(ctx, text(args, "filePath")?));
            Some(effects)
        }
        "office_write" => {
            let file_path = text(args, "filePath")?;
            let spec = args.get("spec").cloned().unwrap_or_default();
            let mut effects = ToolEffects::default();
            crate::tools::office_write::generated_paths(file_path, &spec)
                .iter()
                .for_each(|path| effects.write(edit_pattern(ctx, path)));
            Some(effects)
        }
        "apply_patch" => patch_effects(ctx, text(args, "patchText")?),
        "webfetch" => {
            let field = ellmgate_engine_config::tool_argument_key::managed_target_field(name)?;
            let url = text(args, field)?.to_string();
            let mut effects = ToolEffects::default();
            effects.capabilities.insert(Capability::NetworkOutbound);
            effects.targets.push(url.clone());
            effects.intents.push(Intent::Network {
                url: Some(url),
                method: None,
            });
            Some(effects)
        }
        "websearch" => Some(ToolEffects {
            capabilities: std::iter::once(Capability::NetworkOutbound).collect(),
            targets: vec![String::from(EVERY_SEARCH)],
            intents: vec![Intent::Network {
                url: Some(String::from(EVERY_SEARCH)),
                method: None,
            }],
        }),
        "read" => {
            let path = resolve_path(&ctx.cwd, text(args, "filePath")?)
                .to_string_lossy()
                .replace('\\', "/");
            Some(ToolEffects {
                intents: vec![Intent::Read { path }],
                ..ToolEffects::default()
            })
        }
        _ => None,
    }
}
