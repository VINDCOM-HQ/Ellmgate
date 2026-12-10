use std::sync::OnceLock;

use ellmgate_office::{Assets, Written};
use serde_json::Value;

pub const ENTERPRISE_RENDER_REQUIRED: &str = "needs Ellmgate Enterprise document rendering";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PageRequest {
    pub first: usize,
    pub count: usize,
    pub max_width: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageImages {
    pub images: Vec<Vec<u8>>,
    pub total: usize,
}

pub trait OfficeRenderHooks: Send + Sync {
    fn pdf_from_flow(
        &self,
        _spec: &Value,
        _assets: &dyn Assets,
    ) -> Option<ellmgate_office::Result<Written>> {
        None
    }

    fn flow_pages(
        &self,
        _spec: &Value,
        _assets: &dyn Assets,
        _request: PageRequest,
    ) -> Option<ellmgate_office::Result<PageImages>> {
        None
    }
}

pub struct CommunityOfficeRenderHooks;

impl OfficeRenderHooks for CommunityOfficeRenderHooks {}

static COMMUNITY: CommunityOfficeRenderHooks = CommunityOfficeRenderHooks;
static HOOKS: OnceLock<&'static dyn OfficeRenderHooks> = OnceLock::new();

pub fn install(hooks: &'static dyn OfficeRenderHooks) -> bool {
    HOOKS.set(hooks).is_ok()
}

pub fn hooks() -> &'static dyn OfficeRenderHooks {
    HOOKS.get().copied().unwrap_or(&COMMUNITY)
}

#[cfg(test)]
#[path = "office_render_seam_tests.rs"]
mod tests;
