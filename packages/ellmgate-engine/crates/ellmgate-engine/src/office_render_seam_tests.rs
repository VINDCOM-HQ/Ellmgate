use serde_json::json;

use super::*;

#[test]
fn the_community_hooks_render_nothing() {
    let spec = json!({ "format": "pdf", "content": ["# Title"] });
    let request = PageRequest {
        first: 1,
        count: 4,
        max_width: 1600,
    };
    assert!(
        CommunityOfficeRenderHooks
            .pdf_from_flow(&spec, &ellmgate_office::NoAssets)
            .is_none()
    );
    assert!(
        CommunityOfficeRenderHooks
            .flow_pages(&spec, &ellmgate_office::NoAssets, request)
            .is_none()
    );
}

#[test]
fn an_uninstalled_process_uses_the_community_hooks() {
    let installed: *const dyn OfficeRenderHooks = hooks();
    let community: *const dyn OfficeRenderHooks = &COMMUNITY;
    assert!(std::ptr::addr_eq(installed, community));
}
