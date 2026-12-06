pub mod registry;
pub mod reqwest_executor;
pub mod resolve;

pub use ellmgate_declarative::{ResolvedDeclarativePlugin, parse_manifest};

pub fn resolved_plugin(
    wire: crate::admin::ResolvedDeclarativeWire,
) -> Result<ResolvedDeclarativePlugin, Vec<String>> {
    let manifest = ellmgate_declarative::validate_manifest(wire.manifest)?;
    Ok(ResolvedDeclarativePlugin {
        manifest,
        secrets: wire
            .secrets
            .into_iter()
            .map(|(name, value)| (name, serde_json::Value::String(value)))
            .collect(),
        allowed_hosts: wire.allowed_hosts,
    })
}
pub use registry::DeclarativeRegistry;
pub use reqwest_executor::ReqwestExecutor;
