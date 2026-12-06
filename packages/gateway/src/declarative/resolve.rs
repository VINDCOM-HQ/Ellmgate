use crate::web::fetch::HostResolver;
use ellmgate_declarative::{ResolvedHost, check_host, screen_addresses};
use std::net::{IpAddr, SocketAddr};

pub enum Resolution {
    Pinned(ResolvedHost),
    Unresolved,
}

pub async fn resolve_or_defer_with(
    raw_url: &str,
    allowed_hosts: &[String],
    resolver: &dyn HostResolver,
) -> Result<Resolution, String> {
    let target = check_host(raw_url, allowed_hosts)?;
    let answers = match target.host.parse::<IpAddr>() {
        Ok(address) => vec![SocketAddr::new(address, target.port)],
        Err(_) => match resolver.resolve(&target.host, target.port).await {
            Ok(found) => found,
            Err(_) => return Ok(Resolution::Unresolved),
        },
    };
    Ok(match screen_addresses(&target.host, answers)? {
        Some(resolved) => Resolution::Pinned(resolved),
        None => Resolution::Unresolved,
    })
}
