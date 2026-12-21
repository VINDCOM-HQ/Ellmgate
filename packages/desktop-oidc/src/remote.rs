use std::time::Duration;

pub const MAX_REMOTE_BYTES: usize = 64 * 1024;

pub fn is_loopback(url: &reqwest::Url) -> bool {
    let host = url.host_str().unwrap_or_default();
    let unbracketed = host.trim_start_matches('[').trim_end_matches(']');
    match unbracketed.parse::<std::net::IpAddr>() {
        Ok(address) => address.is_loopback(),
        Err(_) => host.eq_ignore_ascii_case("localhost"),
    }
}

pub fn secure_remote_url_for(raw: &str, allow_loopback_http: bool) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(raw.trim()).map_err(|_| String::from("insecure_url"))?;
    let secure = match url.scheme() {
        "https" => true,
        "http" => allow_loopback_http && is_loopback(&url),
        _ => false,
    };
    if !secure || url.host_str().is_none() || !url.username().is_empty() || url.password().is_some()
    {
        return Err(String::from("insecure_url"));
    }
    Ok(url)
}

pub fn secure_remote_url(raw: &str) -> Result<reqwest::Url, String> {
    secure_remote_url_for(raw, development_transport())
}

pub fn development_transport() -> bool {
    cfg!(debug_assertions)
        && std::env::var("ELLMGATE_ENV").as_deref() == Ok("development")
        && std::env::var("NODE_ENV").as_deref() != Ok("production")
}

const USER_AGENT_PRODUCT: &str = "Ellmgate-Oidc";

pub fn user_agent() -> String {
    format!(
        "{USER_AGENT_PRODUCT}/{}",
        ellmgate_product_version::current()
    )
}

pub fn remote_client(timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(user_agent())
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
        .build()
        .map_err(|_| String::from("client_unavailable"))
}

pub async fn read_capped(mut response: reqwest::Response, limit: usize) -> Result<String, String> {
    if response
        .content_length()
        .is_some_and(|length| length > limit as u64)
    {
        return Err(String::from("reply_too_large"));
    }
    let mut bytes: Vec<u8> = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| String::from("unavailable"))?
    {
        if bytes.len() + chunk.len() > limit {
            return Err(String::from("reply_too_large"));
        }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes).map_err(|_| String::from("unavailable"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_https_or_loopback_http_when_allowed() {
        assert!(
            secure_remote_url_for(
                "https://idp.example/.well-known/openid-configuration",
                false
            )
            .is_ok()
        );
        assert!(secure_remote_url_for("http://idp.example/x", true).is_err());
        assert!(secure_remote_url_for("http://127.0.0.1:5173/x", false).is_err());
        assert!(secure_remote_url_for("http://127.0.0.1:5173/x", true).is_ok());
        assert!(secure_remote_url_for("http://localhost:5173/x", true).is_ok());
        assert!(secure_remote_url_for("http://[::1]:5173/x", true).is_ok());
        assert!(secure_remote_url_for("https://user:pw@idp.example/x", false).is_err());
        assert!(secure_remote_url_for("file:///etc/passwd", true).is_err());
        assert!(secure_remote_url_for("not a url", true).is_err());
    }

    #[test]
    fn every_identity_provider_call_names_the_product() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let address = listener.local_addr().expect("address");
        let seen = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut head = [0_u8; 4096];
            let read = stream.read(&mut head).expect("read");
            let _ = stream.write_all(
                b"HTTP/1.1 204 No Content
Connection: close

",
            );
            String::from_utf8_lossy(&head[..read]).to_ascii_lowercase()
        });
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime");
        let client = remote_client(Duration::from_secs(5)).expect("client");
        runtime.block_on(async {
            let _ = client.get(format!("http://{address}/")).send().await;
        });
        let head = seen.join().expect("joined");
        assert!(user_agent().starts_with("Ellmgate-Oidc/"));
        assert!(head.contains(&format!(
            "user-agent: {}",
            user_agent().to_ascii_lowercase()
        )));
    }
}
