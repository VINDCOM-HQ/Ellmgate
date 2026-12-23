use super::*;

#[test]
fn every_console_facing_route_lives_under_the_callers_internal_prefix() {
    for (method, path) in ROUTES {
        assert!(path.starts_with("/internal/v1/console/"), "{method} {path}");
        assert!(!path.contains("tenant"), "{method} {path}");
        assert!(!path.contains("/admin"), "{method} {path}");
    }
}

#[test]
fn no_console_facing_route_takes_a_body_on_get_or_delete() {
    let source = include_str!("console_internal.rs");
    assert!(!source.contains("delete("));
    for (method, _) in ROUTES {
        assert!(matches!(*method, "GET" | "POST"), "{method}");
    }
}

#[test]
fn the_router_registers_each_listed_route_once() {
    let source = include_str!("console_internal.rs");
    let router = source.split("pub fn router()").nth(1).unwrap_or_default();
    assert_eq!(router.matches(".route(").count(), ROUTES.len());
    for name in [
        "SESSION_MESSAGES_PATH",
        "MCP_CREDENTIAL_PURGES_PATH",
        "WEB_SEARCH_HEALTH_PATH",
        "OLLAMA_CONNECTION_CHECK_PATH",
        "MCP_AUTHORIZATION_DISCOVERIES_PATH",
    ] {
        assert_eq!(router.matches(name).count(), 1, "{name}");
    }
}
