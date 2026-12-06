use std::future::Future;
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

pub(crate) const TIMEOUT: Duration = Duration::from_secs(5);

pub(crate) fn environment_lock() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    LOCK.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

pub(crate) async fn within<T>(future: impl Future<Output = T>) -> T {
    match tokio::time::timeout(TIMEOUT, future).await {
        Ok(value) => value,
        Err(_) => panic!("a networked test step took longer than {TIMEOUT:?}"),
    }
}

fn content_length(head: &str) -> usize {
    head.lines()
        .find_map(|line| {
            line.to_ascii_lowercase()
                .strip_prefix("content-length:")
                .map(|value| value.trim().parse::<usize>().unwrap_or(0))
        })
        .unwrap_or(0)
}

pub(crate) async fn read_request(stream: &mut TcpStream) -> String {
    let mut request = Vec::new();
    let mut buffer = [0u8; 4096];
    while let Ok(read) = stream.read(&mut buffer).await {
        if read == 0 {
            break;
        }
        request.extend_from_slice(&buffer[..read]);
        let text = String::from_utf8_lossy(&request).to_string();
        if let Some((head, rest)) = text.split_once("\r\n\r\n")
            && rest.len() >= content_length(head)
        {
            break;
        }
    }
    String::from_utf8_lossy(&request).to_string()
}

pub(crate) async fn one_shot(
    status: u16,
    headers: &'static str,
    body: &'static str,
) -> (String, JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let url = format!("http://{}", listener.local_addr().expect("address"));
    let task = tokio::spawn(async move {
        let Ok((mut stream, _)) = listener.accept().await else {
            return String::new();
        };
        let request = read_request(&mut stream).await;
        let reply = format!(
            "HTTP/1.1 {status} X\r\n{headers}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = stream.write_all(reply.as_bytes()).await;
        request
    });
    (url, task)
}

#[tokio::test]
async fn the_local_engine_client_never_goes_through_a_proxy() {
    let proxy = TcpListener::bind("127.0.0.1:0").await.expect("bind proxy");
    let proxy_url = format!("http://{}", proxy.local_addr().expect("address"));
    let previous: Vec<(&str, Option<std::ffi::OsString>)> =
        ["HTTP_PROXY", "http_proxy", "ALL_PROXY"]
            .into_iter()
            .map(|name| (name, std::env::var_os(name)))
            .collect();
    let (url, task) = one_shot(200, "", "{}").await;
    let client = {
        let _environment = environment_lock();
        for (name, _) in &previous {
            unsafe { std::env::set_var(name, &proxy_url) };
        }
        let client = crate::Client::new(url).with_basic_auth("ellmgate", "secret");
        for (name, value) in previous {
            unsafe {
                match value {
                    Some(value) => std::env::set_var(name, value),
                    None => std::env::remove_var(name),
                }
            }
        }
        client
    };
    let _ = within(client.system_health()).await;
    let request = within(task).await.expect("request");
    assert!(request.starts_with("GET /api/v1/system/health "));
    let proxied = tokio::time::timeout(Duration::from_millis(200), proxy.accept()).await;
    assert!(proxied.is_err(), "the proxy must never be contacted");
}
