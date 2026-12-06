use std::io::{Read, Write};
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener};
use std::thread;

use super::*;

fn serve_once(response: &'static [u8]) -> (SocketAddr, thread::JoinHandle<Vec<u8>>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind probe test listener");
    let address = listener.local_addr().expect("probe test listener address");
    let server = thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("accept probe");
        let mut request = vec![0_u8; 512];
        let read = stream.read(&mut request).expect("read probe request");
        stream.write_all(response).expect("write probe response");
        request.truncate(read);
        request
    });
    (address, server)
}

#[test]
fn probes_loopback_when_bound_to_every_ipv4_address() {
    assert_eq!(
        probe_target("0.0.0.0:8787"),
        Some(SocketAddr::new(Ipv4Addr::LOCALHOST.into(), 8787))
    );
}

#[test]
fn probes_loopback_when_bound_to_every_ipv6_address() {
    assert_eq!(
        probe_target("[::]:9000"),
        Some(SocketAddr::new(Ipv6Addr::LOCALHOST.into(), 9000))
    );
}

#[test]
fn probes_a_specific_bind_address_as_given() {
    assert_eq!(
        probe_target("10.1.2.3:8787"),
        Some(SocketAddr::new(Ipv4Addr::new(10, 1, 2, 3).into(), 8787))
    );
}

#[test]
fn refuses_an_unparseable_bind_address() {
    assert_eq!(probe_target("gateway:8787"), None);
    assert_eq!(probe_target(""), None);
}

#[test]
fn accepts_only_a_success_status_line() {
    assert!(status_is_success(b"HTTP/1.1 200 OK\r\n"));
    assert!(status_is_success(b"HTTP/1.0 204 No Content\r\n"));
    assert!(!status_is_success(b"HTTP/1.1 503 Service Unavailable\r\n"));
    assert!(!status_is_success(b"HTTP/1.1 301 Moved\r\n"));
    assert!(!status_is_success(b"SSH-2.0-OpenSSH\r\n"));
    assert!(!status_is_success(b"HTTP/1.1 2"));
    assert!(!status_is_success(b""));
}

#[test]
fn reports_healthy_when_the_gateway_answers_200() {
    let (address, server) =
        serve_once(b"HTTP/1.1 200 OK\r\ncontent-length: 15\r\n\r\n{\"status\":\"ok\"}");
    assert!(probe(&address.to_string()).expect("probe"));
    let request = String::from_utf8(server.join().expect("server thread")).expect("utf8 request");
    assert!(request.starts_with("GET /health HTTP/1.1\r\n"));
}

#[test]
fn reports_unhealthy_when_the_gateway_answers_503() {
    let (address, server) =
        serve_once(b"HTTP/1.1 503 Service Unavailable\r\ncontent-length: 0\r\n\r\n");
    assert!(!probe(&address.to_string()).expect("probe"));
    server.join().expect("server thread");
}

#[test]
fn fails_when_nothing_listens() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let address = listener.local_addr().expect("address");
    drop(listener);
    assert!(probe(&address.to_string()).is_err());
}

#[test]
fn maps_the_probe_outcome_to_an_exit_code() {
    let (address, server) = serve_once(b"HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n");
    assert_eq!(exit_code(&address.to_string()), 0);
    server.join().expect("server thread");
    assert_eq!(exit_code("not-an-address"), 1);
}
