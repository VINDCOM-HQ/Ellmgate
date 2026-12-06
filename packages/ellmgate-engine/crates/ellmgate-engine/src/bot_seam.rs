use std::future::Future;
use std::pin::Pin;
use std::sync::OnceLock;

use reqwest::header::HeaderMap;
use serde_json::Value;

use crate::tools::ToolResult;
use crate::turn_gate::{ModelRef, Refusal};

pub const ENTERPRISE_REQUIRED: &str = "Bot hosts require the Enterprise edition";

pub type CliDispatch<'a> = Pin<Box<dyn Future<Output = Option<i32>> + 'a>>;

pub trait BotWorkerHooks: Send + Sync {
    fn cli_dispatch<'a>(&'a self, args: &'a [String]) -> CliDispatch<'a>;
    fn harden(&self, args: &[String]) -> anyhow::Result<bool>;
    fn layout_home(&self, args: &[String]) -> Option<std::path::PathBuf>;
    fn active(&self) -> bool;
    fn gateway_auth_headers(&self, method: &str, url: &str, access_token: &str) -> HeaderMap;
    fn managed_config(&self) -> Option<Value>;
    fn gateway_url(&self) -> Option<String>;
    fn guarded(
        &self,
        name: &str,
        args: &Value,
        directory: &str,
        run: &dyn Fn() -> anyhow::Result<ToolResult>,
    ) -> anyhow::Result<ToolResult>;
    fn narrow_tools(
        &self,
        definitions: Vec<Value>,
        server_of: &dyn Fn(&str) -> Option<String>,
    ) -> Vec<Value>;
    fn refuse_tool(
        &self,
        name: &str,
        args: &Value,
        mcp_server: Option<&str>,
        directory: &str,
    ) -> Option<&'static str>;
    fn model_refusal(&self, requested: &[ModelRef]) -> Option<Refusal>;
}

pub fn bot_invocation(args: &[String]) -> bool {
    let has = |flag: &str| args.iter().any(|arg| arg == flag);
    match args.first().map(String::as_str) {
        Some("bot-supervisor" | "bot") => true,
        Some("serve") => has("--bot-worker"),
        Some("enrollment") => has("--bot-replica"),
        _ => false,
    }
}

pub struct CommunityBotHooks;

impl BotWorkerHooks for CommunityBotHooks {
    fn cli_dispatch<'a>(&'a self, args: &'a [String]) -> CliDispatch<'a> {
        Box::pin(async move {
            if bot_invocation(args) {
                eprintln!("{ENTERPRISE_REQUIRED}");
                return Some(1);
            }
            None
        })
    }

    fn harden(&self, args: &[String]) -> anyhow::Result<bool> {
        if bot_invocation(args) {
            anyhow::bail!(ENTERPRISE_REQUIRED)
        }
        Ok(false)
    }

    fn layout_home(&self, _args: &[String]) -> Option<std::path::PathBuf> {
        None
    }

    fn active(&self) -> bool {
        false
    }

    fn gateway_auth_headers(&self, _method: &str, _url: &str, _access_token: &str) -> HeaderMap {
        HeaderMap::new()
    }

    fn managed_config(&self) -> Option<Value> {
        None
    }

    fn gateway_url(&self) -> Option<String> {
        None
    }

    fn guarded(
        &self,
        _name: &str,
        _args: &Value,
        _directory: &str,
        run: &dyn Fn() -> anyhow::Result<ToolResult>,
    ) -> anyhow::Result<ToolResult> {
        run()
    }

    fn narrow_tools(
        &self,
        definitions: Vec<Value>,
        _server_of: &dyn Fn(&str) -> Option<String>,
    ) -> Vec<Value> {
        definitions
    }

    fn refuse_tool(
        &self,
        _name: &str,
        _args: &Value,
        _mcp_server: Option<&str>,
        _directory: &str,
    ) -> Option<&'static str> {
        None
    }

    fn model_refusal(&self, _requested: &[ModelRef]) -> Option<Refusal> {
        None
    }
}

static COMMUNITY: CommunityBotHooks = CommunityBotHooks;
static HOOKS: OnceLock<&'static dyn BotWorkerHooks> = OnceLock::new();

pub fn install(hooks: &'static dyn BotWorkerHooks) -> bool {
    HOOKS.set(hooks).is_ok()
}

pub fn hooks() -> &'static dyn BotWorkerHooks {
    HOOKS.get().copied().unwrap_or(&COMMUNITY)
}

#[cfg(test)]
#[path = "bot_seam_tests.rs"]
mod tests;
