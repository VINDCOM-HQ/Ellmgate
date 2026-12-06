use std::collections::BTreeSet;

use ellmgate_gateway_api::routes::ROUTES;

const ROUTER: &str = include_str!("mod.rs");
const MCP_OAUTH_ROUTER: &str = include_str!("mcp_oauth/mod.rs");

fn function_body<'a>(source: &'a str, signature: &str) -> &'a str {
    let start = source
        .find(signature)
        .unwrap_or_else(|| panic!("{signature} is missing"));
    let rest = &source[start..];
    let end = rest.find("\n}\n").unwrap_or(rest.len());
    &rest[..end]
}

fn route_calls(body: &str) -> Vec<&str> {
    let mut calls = Vec::new();
    let mut rest = body;
    while let Some(start) = rest.find(".route(") {
        let open = start + ".route".len();
        let mut depth = 0usize;
        let mut close = open;
        for (offset, ch) in rest[open..].char_indices() {
            match ch {
                '(' => depth += 1,
                ')' => {
                    depth -= 1;
                    if depth == 0 {
                        close = open + offset;
                        break;
                    }
                }
                _ => {}
            }
        }
        calls.push(&rest[open + 1..close]);
        rest = &rest[close..];
    }
    calls
}

fn registered(body: &str) -> BTreeSet<(String, String)> {
    let mut out = BTreeSet::new();
    for call in route_calls(body) {
        let path = call
            .split('"')
            .nth(1)
            .expect("each route names a literal path")
            .to_string();
        let handlers = &call[call.find(',').expect("each route has handlers")..];
        for method in ["get", "post", "put", "patch", "delete"] {
            let bare = format!("{method}(");
            let chained = format!(".{method}(");
            let first = handlers
                .trim_start_matches([',', ' ', '\n'])
                .starts_with(&bare);
            if first || handlers.contains(&chained) {
                out.insert((method.to_string(), path.clone()));
            }
        }
    }
    out
}

fn router_routes() -> BTreeSet<(String, String)> {
    let mut routes = registered(function_body(ROUTER, "pub fn native_routes()"));
    routes.extend(registered(function_body(
        MCP_OAUTH_ROUTER,
        "pub fn native_routes()",
    )));
    routes
}

fn catalogue_routes() -> BTreeSet<(String, String)> {
    ROUTES
        .iter()
        .map(|route| (route.method.as_str().to_string(), route.path.to_string()))
        .collect()
}

#[test]
fn every_native_route_is_in_the_gateway_api_catalogue() {
    assert_eq!(router_routes(), catalogue_routes());
}

#[test]
fn the_route_scan_reads_chained_methods() {
    let body = r#".route("/api/v1/a", get(x::a).post(x::b).delete(x::c))
        .route(
            "/api/v1/b/{id}",
            patch(x::d),
        )"#;
    let routes = registered(body);
    assert!(routes.contains(&(String::from("get"), String::from("/api/v1/a"))));
    assert!(routes.contains(&(String::from("post"), String::from("/api/v1/a"))));
    assert!(routes.contains(&(String::from("delete"), String::from("/api/v1/a"))));
    assert!(routes.contains(&(String::from("patch"), String::from("/api/v1/b/{id}"))));
    assert_eq!(routes.len(), 4);
}
