use reqwest::Url;

pub const LOOPBACK_HOST: &str = "127.0.0.1";
pub const LOOPBACK_PORTS: [u16; 3] = [19284, 19285, 19286];
pub const DEFAULT_REDIRECT_URI: &str = "https://127.0.0.1:19284/auth/callback";

fn refused(redirect_uri: &str) -> String {
    format!(
        "The sign-in redirect {redirect_uri} must be http on 127.0.0.1, localhost or [::1] with an explicit port"
    )
}

fn is_loopback_host(url: &Url) -> bool {
    matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
}

pub fn parse_loopback_redirect(redirect_uri: &str) -> Result<(u16, String), String> {
    let url = Url::parse(redirect_uri).map_err(|_| refused(redirect_uri))?;
    let plain = matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none();
    let port = url.port().filter(|_| plain && is_loopback_host(&url));
    port.map(|port| (port, url.path().to_string()))
        .ok_or_else(|| refused(redirect_uri))
}

fn callback_scheme(development: bool, has_certificate: bool) -> &'static str {
    if development && !has_certificate {
        "http"
    } else {
        "https"
    }
}

pub fn loopback_redirect(redirect_uri: &str, port: u16) -> Result<String, String> {
    let (_configured, path) = parse_loopback_redirect(redirect_uri)?;
    let scheme = callback_scheme(
        crate::remote::development_transport(),
        std::env::var_os("ELLMGATE_ENGINE_TLS_CERT_FILE").is_some(),
    );
    Ok(format!("{scheme}://{LOOPBACK_HOST}:{port}{path}"))
}

pub fn canonical_redirect(redirect_uri: &str) -> Result<String, String> {
    let (port, _path) = parse_loopback_redirect(redirect_uri)?;
    loopback_redirect(redirect_uri, port)
}

pub fn candidate_ports(configured: u16) -> Vec<u16> {
    if !LOOPBACK_PORTS.contains(&configured) {
        return vec![configured];
    }
    std::iter::once(configured)
        .chain(
            LOOPBACK_PORTS
                .into_iter()
                .filter(|port| *port != configured),
        )
        .collect()
}

#[cfg(test)]
#[path = "loopback_tests.rs"]
mod tests;
