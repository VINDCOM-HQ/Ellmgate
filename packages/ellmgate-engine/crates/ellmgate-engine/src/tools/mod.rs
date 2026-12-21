pub mod apply_patch;
pub use ellmgate_engine_api::tool_metadata::ToolMetadata;
pub mod bash;
pub mod edit;
pub mod external_directory;
pub mod path_guard;
pub use external_directory::external_directory_request;
#[cfg(test)]
mod external_directory_tests;
pub mod file_walk;
pub mod glob;
pub mod governed_shell;
pub mod grep;
pub mod invalid;
pub mod ls;
pub mod memory_tool;
#[cfg(test)]
mod memory_tool_tests;
pub mod office_write;
pub mod output_cap;
pub(crate) mod process_tree;
pub mod question_tool;
pub mod read;
pub mod session_search;
pub(crate) mod session_view;
pub mod shell_invocation;
pub mod task_teammate;
pub mod text_search;
pub mod todo;
pub mod trusted_program;
#[cfg(test)]
pub(crate) mod web_access_wiring_tests;
pub mod web_egress;
pub(crate) mod web_gateway;
#[cfg(test)]
mod web_gateway_tests;
#[cfg(test)]
mod web_parity_fixture_tests;
pub mod web_policy;
pub mod webfetch;
pub mod websearch;
pub mod write;

use std::path::{Path, PathBuf};

use serde_json::{Value, json};

const ALWAYS_BEFORE_MEMORY: [&str; 13] = [
    "bash",
    "read",
    "glob",
    "grep",
    "edit",
    "write",
    "office_write",
    "task",
    "teammate",
    "webfetch",
    "todowrite",
    "websearch",
    "session_search",
];

pub fn tool_ids_list(directory: &str) -> Vec<String> {
    let config = crate::config_get::config_get_internal(directory);
    let mut ids: Vec<String> = vec![String::from("invalid"), String::from(question_tool::NAME)];
    for name in ALWAYS_BEFORE_MEMORY {
        ids.push(name.to_string());
    }
    if crate::repository_index::available(directory) {
        ids.push(crate::repository_index::NAME.to_string());
    }
    if crate::agent_controls::host_client() == Some(ellmgate_engine_config::ClientApp::Desktop) {
        ids.push(session_view::NAME.to_string());
    }
    if crate::memory::is_enabled(&config) {
        ids.push(String::from("remember"));
        ids.push(String::from("recall"));
    }
    ids.extend(
        crate::tool_seam::definitions(&config)
            .iter()
            .map(|definition| definition.name.to_string()),
    );
    ids.push(String::from("skill"));
    ids.push(String::from("apply_patch"));
    for name in [
        "plan_exit",
        "plan_enter",
        "spec_exit",
        "spec_enter",
        "harness_enter",
        "harness_exit",
    ] {
        ids.push(name.to_string());
    }
    ids.extend(
        crate::declarative::plugins::keys(directory)
            .into_iter()
            .filter(|name| name != crate::repository_index::NAME && name != session_view::NAME),
    );
    ids
}

pub fn resolve_path(cwd: &str, file_path: &str) -> PathBuf {
    let candidate = Path::new(file_path);
    if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        Path::new(cwd).join(file_path)
    }
}

pub fn relative_to(base: &str, target: &Path) -> String {
    pathdiff::diff_paths(target, base)
        .map(|path| path.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|| target.to_string_lossy().to_string())
}

pub struct ToolContext {
    pub session_id: String,
    pub message_id: String,
    pub worktree: String,
    pub cwd: String,
    pub directory: String,
}

#[derive(Debug, PartialEq)]
pub struct ToolResult {
    pub title: String,
    pub output: String,
    pub metadata: Option<ToolMetadata>,
}

#[cfg(test)]
impl ToolResult {
    pub fn metadata_json(&self) -> Value {
        serde_json::to_value(&self.metadata).unwrap_or(Value::Null)
    }
}

pub fn dispatch(name: &str, args: &Value, ctx: &ToolContext) -> anyhow::Result<ToolResult> {
    match name {
        "read" => read::execute(args, ctx),
        "write" => write::execute(args, ctx),
        "office_write" => office_write::execute(args, ctx),
        "edit" => edit::execute(args, ctx),
        "glob" => glob::execute(args, ctx),
        "grep" => grep::execute(args, ctx),
        "list" => ls::execute(args, ctx),
        "bash" => bash::execute(args, ctx),
        "todowrite" => todo::execute(args, ctx),
        "session_search" => session_search::execute(args, ctx),
        session_view::NAME => session_view::execute(args),
        "apply_patch" => apply_patch::execute(args, ctx),
        "invalid" => invalid::execute(args, ctx),
        "websearch" => websearch::execute(args, ctx),
        "webfetch" => webfetch::execute(args, ctx),
        "remember" => memory_tool::remember(args, ctx),
        "recall" => memory_tool::recall(args, ctx),
        other => crate::tool_seam::dispatch_with(crate::tool_seam::hooks(), other, args, ctx),
    }
}

pub fn edit_pattern(ctx: &ToolContext, file_path: &str) -> String {
    let target = path_guard::resolve_from(&ctx.cwd, file_path)
        .unwrap_or_else(|_| resolve_path(&ctx.cwd, file_path));
    let worktree = dunce::canonicalize(&ctx.worktree)
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_else(|_| ctx.worktree.clone());
    relative_to(&worktree, &target)
}

const INERT_TOOLS: [&str; 1] = ["invalid"];

pub(crate) fn is_inert(name: &str) -> bool {
    INERT_TOOLS.contains(&name)
}

pub(crate) fn fallback_request(name: &str) -> (String, Vec<String>, Vec<String>) {
    let permission = match name {
        "write" | "apply_patch" | "office_write" => "edit",
        other => other,
    };
    (
        permission.to_string(),
        vec![String::from("*")],
        vec![String::from("*")],
    )
}

fn managed_target<'a>(name: &str, args: &'a Value) -> Option<&'a str> {
    let field = ellmgate_engine_config::tool_argument_key::managed_target_field(name)?;
    args.get(field).and_then(Value::as_str)
}

pub fn permission_request(
    name: &str,
    args: &Value,
    ctx: &ToolContext,
) -> Option<(String, Vec<String>, Vec<String>)> {
    match name {
        "read" => {
            let file_path = args.get("filePath").and_then(Value::as_str)?;
            let resolved = resolve_path(&ctx.cwd, file_path)
                .to_string_lossy()
                .replace('\\', "/");
            Some((
                String::from("read"),
                vec![resolved],
                vec![String::from("*")],
            ))
        }
        "write" | "edit" => {
            let file_path = args.get("filePath").and_then(Value::as_str)?;
            let relative = edit_pattern(ctx, file_path);
            Some((String::from("edit"), vec![relative.clone()], vec![relative]))
        }
        crate::repository_index::NAME => {
            let query = crate::repository_index::permission_query(args)?;
            Some((
                String::from(crate::repository_index::NAME),
                vec![query],
                vec![String::from("*")],
            ))
        }
        "glob" | "grep" => {
            let pattern = args.get("pattern").and_then(Value::as_str)?;
            Some((
                name.to_string(),
                vec![pattern.to_string()],
                vec![String::from("*")],
            ))
        }
        "list" => {
            let search = match args.get("path").and_then(Value::as_str) {
                Some(path) if !path.is_empty() => resolve_path(&ctx.cwd, path),
                _ => Path::new(&ctx.cwd).join("."),
            };
            Some((
                String::from("list"),
                vec![search.to_string_lossy().replace('\\', "/")],
                vec![String::from("*")],
            ))
        }
        "bash" => {
            let command = args.get("command").and_then(Value::as_str)?;
            Some((
                String::from("bash"),
                vec![command.to_string()],
                vec![command.to_string()],
            ))
        }
        "remember" => Some(memory_tool::remember_permission(args)),
        "recall" => Some(memory_tool::recall_permission()),
        session_view::NAME => Some((
            session_view::NAME.to_string(),
            vec!["*".to_string()],
            vec!["*".to_string()],
        )),
        "todowrite" => Some((
            String::from("todowrite"),
            vec![String::from("*")],
            vec![String::from("*")],
        )),
        "apply_patch" => {
            let patch_text = args.get("patchText").and_then(Value::as_str)?;
            let patterns = apply_patch::permission_patterns(ctx, patch_text)?;
            Some((String::from("edit"), patterns.clone(), patterns))
        }
        "office_write" => {
            let file_path = args.get("filePath").and_then(Value::as_str)?;
            let spec = args.get("spec").cloned().unwrap_or_default();
            let patterns: Vec<String> = office_write::generated_paths(file_path, &spec)
                .iter()
                .map(|path| edit_pattern(ctx, path))
                .collect();
            Some((String::from("edit"), patterns.clone(), patterns))
        }
        "websearch" => {
            let query = managed_target(name, args)?;
            Some((
                String::from("websearch"),
                vec![query.to_string()],
                vec![String::from("*")],
            ))
        }
        "webfetch" => {
            let url = managed_target(name, args)?;
            let always = reqwest::Url::parse(url)
                .map(|parsed| format!("{}/*", parsed.origin().ascii_serialization()))
                .unwrap_or_else(|_| url.to_string());
            Some((
                String::from("webfetch"),
                vec![url.to_string()],
                vec![always],
            ))
        }
        other => {
            crate::tool_seam::permission_request_with(crate::tool_seam::hooks(), other, args, ctx)
        }
    }
}

pub fn definitions() -> Vec<Value> {
    vec![
        json!({
            "type": "function",
            "function": {
                "name": "read",
                "description": read::DESCRIPTION,
                "parameters": {
                    "type": "object",
                    "properties": {
                        "filePath": { "type": "string", "description": "Path of the file to open" },
                        "offset": { "type": "number", "description": "Zero-based line to begin at" },
                        "limit": { "type": "number", "description": "How many lines to return; 800 when omitted" },
                        "range": { "type": "string", "description": "For Excel, PDF and PowerPoint files only: the part to show, such as Sheet1!A1:H200, Sheet1, 3-5 (pages or slides)" }
                    },
                    "required": ["filePath"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "write",
                "description": write::DESCRIPTION,
                "parameters": {
                    "type": "object",
                    "properties": {
                        "filePath": { "type": "string", "description": "Absolute path of the file to create or overwrite" },
                        "content": { "type": "string", "description": "Full text to store in the file" }
                    },
                    "required": ["filePath", "content"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "edit",
                "description": edit::DESCRIPTION,
                "parameters": {
                    "type": "object",
                    "properties": {
                        "filePath": { "type": "string", "description": "Absolute path of the file to change" },
                        "oldString": { "type": "string", "description": "Exact text currently in the file" },
                        "newString": { "type": "string", "description": "Text that takes its place; must differ from oldString" },
                        "replaceAll": { "type": "boolean", "description": "Change every match of oldString instead of exactly one; false when omitted" }
                    },
                    "required": ["filePath", "oldString", "newString"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "glob",
                "description": glob::DESCRIPTION,
                "parameters": {
                    "type": "object",
                    "properties": {
                        "pattern": { "type": "string", "description": "Glob that file paths must match, such as src/**/*.rs" },
                        "path": { "type": "string", "description": "Folder to search; the working directory when omitted" }
                    },
                    "required": ["pattern"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "grep",
                "description": grep::DESCRIPTION,
                "parameters": {
                    "type": "object",
                    "properties": {
                        "pattern": { "type": "string", "description": "Regular expression to look for inside files" },
                        "path": { "type": "string", "description": "Folder to search; the working directory when omitted" },
                        "include": { "type": "string", "description": "Only search files whose names match this glob, for example *.rs" }
                    },
                    "required": ["pattern"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "list",
                "description": ls::DESCRIPTION,
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Absolute path of the folder to list" },
                        "ignore": { "type": "array", "items": { "type": "string" }, "description": "Globs of entries to leave out" }
                    },
                    "required": []
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "bash",
                "description": bash::DESCRIPTION,
                "parameters": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "description": "Shell command line to run" },
                        "timeout": { "type": "number", "description": "Time limit in milliseconds" },
                        "workdir": { "type": "string", "description": "Folder to run in; defaults to the session folder, which a lone cd command changes" },
                        "description": { "type": "string", "description": "What the command does, in five to ten words, for example: Runs the unit tests" }
                    },
                    "required": ["command", "description"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "todowrite",
                "description": todo::DESCRIPTION,
                "parameters": {
                    "type": "object",
                    "properties": {
                        "todos": {
                            "type": "array",
                            "description": "The whole list as it should now stand",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "content": { "type": "string", "description": "What needs doing, in a short phrase" },
                                    "status": { "type": "string", "description": "One of pending, in_progress, completed or cancelled" },
                                    "priority": { "type": "string", "description": "One of high, medium or low" },
                                    "id": { "type": "string", "description": "Stable id for this item" }
                                },
                                "required": ["content", "status", "priority", "id"]
                            }
                        }
                    },
                    "required": ["todos"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "session_search",
                "description": session_search::DESCRIPTION,
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "The search pattern or technical term to find in past transcripts" },
                        "limit": { "type": "number", "description": "Most results to return; 20 when omitted" }
                    },
                    "required": ["query"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "apply_patch",
                "description": apply_patch::DESCRIPTION,
                "parameters": {
                    "type": "object",
                    "properties": {
                        "patchText": { "type": "string", "description": "Patch in the *** Begin Patch format covering every change" }
                    },
                    "required": ["patchText"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "invalid",
                "description": invalid::DESCRIPTION,
                "parameters": {
                    "type": "object",
                    "properties": {
                        "tool": { "type": "string" },
                        "error": { "type": "string" }
                    },
                    "required": ["tool", "error"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "office_write",
                "description": office_write::DESCRIPTION,
                "parameters": {
                    "type": "object",
                    "properties": {
                        "filePath": { "type": "string", "description": "The absolute path for the output file (.docx, .xlsx, .pptx, or .pdf)" },
                        "spec": { "type": "object", "description": "Description of the document to produce" }
                    },
                    "required": ["filePath", "spec"]
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "websearch",
                "description": websearch::description(),
                "parameters": websearch::parameters()
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "webfetch",
                "description": webfetch::DESCRIPTION,
                "parameters": webfetch::parameters()
            }
        }),
    ]
}

#[cfg(test)]
#[path = "governed_shell_heavy_tests.rs"]
pub(crate) mod governed_shell_heavy_tests;
