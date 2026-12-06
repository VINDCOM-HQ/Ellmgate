pub const MAX_HEADER_BYTES: usize = 16 * 1024;

pub const RESP_FORBIDDEN: &[u8] = b"HTTP/1.1 403 Forbidden\r\n\
Content-Length: 26\r\n\
Connection: close\r\n\
Cache-Control: no-store\r\n\
\r\n\
Blocked by sandbox policy";

pub const RESP_BAD_REQUEST: &[u8] = b"HTTP/1.1 400 Bad Request\r\n\
Content-Length: 11\r\n\
Connection: close\r\n\
\r\n\
Bad Request";

pub const RESP_TOO_LARGE: &[u8] = b"HTTP/1.1 431 Request Header Fields Too Large\r\n\
Content-Length: 17\r\n\
Connection: close\r\n\
\r\n\
Headers too large";

pub const RESP_BAD_GATEWAY: &[u8] = b"HTTP/1.1 502 Bad Gateway\r\n\
Content-Length: 11\r\n\
Connection: close\r\n\
\r\n\
Bad Gateway";

pub const RESP_TUNNEL_OK: &[u8] = b"HTTP/1.1 200 Connection Established\r\n\r\n";

pub const RESP_METHOD_NOT_ALLOWED: &[u8] = b"HTTP/1.1 405 Method Not Allowed\r\n\
Content-Length: 18\r\n\
Allow: GET, POST, PUT, DELETE, HEAD, OPTIONS, PATCH\r\n\
Connection: close\r\n\
\r\n\
Method Not Allowed";

pub const HOP_BY_HOP: &[&str] = &[
    "connection",
    "proxy-connection",
    "proxy-authorization",
    "proxy-authenticate",
    "keep-alive",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
];

pub const ALLOWED_METHODS: &[&str] = &["GET", "POST", "PUT", "DELETE", "HEAD", "OPTIONS", "PATCH"];

pub const DEFAULT_ALLOWED_PORTS: &[u16] = &[80, 443, 8080, 8443];

#[derive(Debug, thiserror::Error)]
pub enum HttpError {
    #[error("io")]
    Io,
    #[error("read timeout")]
    ReadTimeout,
    #[error("eof before headers")]
    Eof,
    #[error("headers too large")]
    HeadersTooLarge,
    #[error("bad request: {0}")]
    BadRequest(&'static str),
    #[error("method not allowed")]
    MethodNotAllowed,
}

impl HttpError {
    pub fn reason_code(&self) -> &'static str {
        match self {
            HttpError::Io => "io",
            HttpError::ReadTimeout => "read_timeout",
            HttpError::Eof => "eof_before_headers",
            HttpError::HeadersTooLarge => "headers_too_large",
            HttpError::BadRequest(s) => s,
            HttpError::MethodNotAllowed => "method_not_allowed",
        }
    }
}

#[derive(Debug)]
pub enum ReadErr {
    Io,
    Eof,
    TooLarge,
}

impl From<ReadErr> for HttpError {
    fn from(e: ReadErr) -> Self {
        match e {
            ReadErr::Io => HttpError::Io,
            ReadErr::Eof => HttpError::Eof,
            ReadErr::TooLarge => HttpError::HeadersTooLarge,
        }
    }
}

#[derive(Debug)]
pub struct ParsedRequest {
    pub method: String,
    pub target: String,
}

pub fn find_crlfcrlf(b: &[u8]) -> Option<usize> {
    b.windows(4).position(|w| w == b"\r\n\r\n")
}

pub fn parse_head(bytes: &[u8]) -> Result<ParsedRequest, HttpError> {
    let mut headers = [httparse::EMPTY_HEADER; 64];
    let mut req = httparse::Request::new(&mut headers);
    let status = req
        .parse(bytes)
        .map_err(|_| HttpError::BadRequest("parse_error"))?;
    if !status.is_complete() {
        return Err(HttpError::BadRequest("incomplete_head"));
    }
    let method = req
        .method
        .ok_or(HttpError::BadRequest("missing_method"))?
        .to_string();
    let target = req
        .path
        .ok_or(HttpError::BadRequest("missing_target"))?
        .to_string();
    Ok(ParsedRequest { method, target })
}

pub fn split_host_port(target: &str) -> Option<(&str, u16)> {
    for b in target.bytes() {
        if b == b'\r' || b == b'\n' || b == b'\t' || b == b' ' || b == 0 {
            return None;
        }
    }
    if let Some(rest) = target.strip_prefix('[') {
        let (host, after) = rest.split_once(']')?;
        let port = after.strip_prefix(':')?.parse().ok()?;
        if host.is_empty() {
            return None;
        }
        return Some((host, port));
    }
    let (h, p) = target.rsplit_once(':')?;
    if h.is_empty() {
        return None;
    }
    let port: u16 = p.parse().ok()?;
    Some((h, port))
}

pub fn parse_absolute_uri(target: &str) -> Option<(String, u16, String)> {
    let rest = target.strip_prefix("http://")?;
    let (auth, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, "/"),
    };
    let (host, port) = if let Some(r) = auth.strip_prefix('[') {
        let (h, after) = r.split_once(']')?;
        let port = match after.strip_prefix(':') {
            Some(p) => p.parse().ok()?,
            None => 80u16,
        };
        (h.to_string(), port)
    } else if let Some((h, p)) = auth.rsplit_once(':') {
        if h.is_empty() {
            return None;
        }
        let port: u16 = p.parse().ok()?;
        (h.to_string(), port)
    } else {
        (auth.to_string(), 80u16)
    };
    if host.is_empty() || path.is_empty() {
        return None;
    }
    Some((host, port, path.to_string()))
}

pub fn is_method_allowed(method: &str) -> bool {
    ALLOWED_METHODS.contains(&method)
}

fn header_byte_ok(b: u8) -> bool {
    b == b'\t' || (0x20..0x7f).contains(&b)
}

pub fn rewrite_request_head(
    original: &[u8],
    req: &ParsedRequest,
    path: &str,
    host: &str,
    port: u16,
) -> Result<Vec<u8>, ()> {
    let head_end = find_crlfcrlf(original).ok_or(())? + 4;
    let head_str = std::str::from_utf8(&original[..head_end]).map_err(|_| ())?;
    let mut lines = head_str.split("\r\n");
    let _ = lines.next();

    let mut out = Vec::with_capacity(original.len());
    out.extend_from_slice(req.method.as_bytes());
    out.push(b' ');
    out.extend_from_slice(path.as_bytes());
    out.extend_from_slice(b" HTTP/1.1\r\n");

    if port == 80 {
        out.extend_from_slice(format!("Host: {host}\r\n").as_bytes());
    } else {
        out.extend_from_slice(format!("Host: {host}:{port}\r\n").as_bytes());
    }

    for line in lines {
        if line.is_empty() {
            continue;
        }
        for b in line.bytes() {
            if !header_byte_ok(b) {
                return Err(());
            }
        }
        let Some((name, _value)) = line.split_once(':') else {
            continue;
        };
        let name_lc = name.trim().to_ascii_lowercase();
        if name_lc == "host" {
            continue;
        }
        if HOP_BY_HOP.contains(&name_lc.as_str()) {
            continue;
        }
        out.extend_from_slice(line.as_bytes());
        out.extend_from_slice(b"\r\n");
    }
    out.extend_from_slice(b"\r\n");
    out.extend_from_slice(&original[head_end..]);
    Ok(out)
}

pub fn is_allowed_port_with(port: u16, extra: &[u16]) -> bool {
    DEFAULT_ALLOWED_PORTS.contains(&port) || extra.contains(&port)
}

#[cfg(test)]
pub fn is_allowed_port(port: u16) -> bool {
    DEFAULT_ALLOWED_PORTS.contains(&port)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_host_port_basic() {
        assert_eq!(
            split_host_port("example.com:443"),
            Some(("example.com", 443))
        );
        assert_eq!(split_host_port("[::1]:8443"), Some(("::1", 8443)));
        assert_eq!(split_host_port(":443"), None);
        assert_eq!(split_host_port("example.com"), None);
        assert_eq!(split_host_port("example.com:abc"), None);
        assert_eq!(split_host_port("exa\r\nmple.com:80"), None);
    }

    #[test]
    fn parse_absolute_basic() {
        let (h, p, pq) = parse_absolute_uri("http://api.example.com/foo?x=1").unwrap();
        assert_eq!(h, "api.example.com");
        assert_eq!(p, 80);
        assert_eq!(pq, "/foo?x=1");
    }

    #[test]
    fn parse_absolute_with_port() {
        let (h, p, pq) = parse_absolute_uri("http://api.example.com:8080/").unwrap();
        assert_eq!(h, "api.example.com");
        assert_eq!(p, 8080);
        assert_eq!(pq, "/");
    }

    #[test]
    fn parse_absolute_rejects_https() {
        assert!(parse_absolute_uri("https://api.example.com/").is_none());
    }

    #[test]
    fn default_allowed_port_set() {
        for p in [80, 443, 8080, 8443] {
            assert!(is_allowed_port(p));
        }
        for p in [1u16, 22, 25, 3306, 9000, 9090, 9999, 10000] {
            assert!(!is_allowed_port(p));
        }
    }

    #[test]
    fn allow_port_extras_opt_in() {
        let extras = [9090u16, 3000u16];
        assert!(is_allowed_port_with(80, &extras));
        assert!(is_allowed_port_with(9090, &extras));
        assert!(is_allowed_port_with(3000, &extras));
        assert!(!is_allowed_port_with(9091, &extras));
        assert!(!is_allowed_port_with(22, &extras));
    }

    #[test]
    fn rewrite_strips_hop_by_hop_and_synthesises_host() {
        let original = b"GET http://api.example.com/foo HTTP/1.1\r\n\
Host: api.example.com\r\n\
Proxy-Connection: keep-alive\r\n\
Proxy-Authorization: Basic secret\r\n\
User-Agent: curl\r\n\
\r\n";
        let req = ParsedRequest {
            method: "GET".into(),
            target: "http://api.example.com/foo".into(),
        };
        let out = rewrite_request_head(original, &req, "/foo", "api.example.com", 80).unwrap();
        let s = std::str::from_utf8(&out).unwrap();
        assert!(s.starts_with("GET /foo HTTP/1.1\r\n"));
        assert!(s.contains("Host: api.example.com\r\n"));
        assert!(s.contains("User-Agent: curl\r\n"));
        assert!(!s.to_ascii_lowercase().contains("proxy-connection"));
        assert!(!s.to_ascii_lowercase().contains("proxy-authorization"));
    }

    #[test]
    fn rewrite_rejects_bare_lf_in_header_value() {
        let mut original = Vec::new();
        original.extend_from_slice(b"GET http://api.example.com/ HTTP/1.1\r\n");
        original.extend_from_slice(b"Host: api.example.com\r\n");
        original.extend_from_slice(b"X-Evil: foo\x0abar\r\n");
        original.extend_from_slice(b"\r\n");
        let req = ParsedRequest {
            method: "GET".into(),
            target: "http://api.example.com/".into(),
        };
        let res = rewrite_request_head(&original, &req, "/", "api.example.com", 80);
        assert!(res.is_err(), "bare LF in header should be rejected");
    }

    #[test]
    fn rewrite_rejects_del_in_header_value() {
        let mut original = Vec::new();
        original.extend_from_slice(b"GET http://api.example.com/ HTTP/1.1\r\n");
        original.extend_from_slice(b"Host: api.example.com\r\n");
        original.extend_from_slice(b"X-Evil: foo\x7fbar\r\n");
        original.extend_from_slice(b"\r\n");
        let req = ParsedRequest {
            method: "GET".into(),
            target: "http://api.example.com/".into(),
        };
        let res = rewrite_request_head(&original, &req, "/", "api.example.com", 80);
        assert!(res.is_err());
    }

    #[test]
    fn is_method_allowed_rejects_noncanonical() {
        assert!(is_method_allowed("GET"));
        assert!(is_method_allowed("POST"));
        assert!(is_method_allowed("PUT"));
        assert!(is_method_allowed("DELETE"));
        assert!(is_method_allowed("HEAD"));
        assert!(is_method_allowed("OPTIONS"));
        assert!(is_method_allowed("PATCH"));

        assert!(!is_method_allowed("PROPFIND"));
        assert!(!is_method_allowed("TRACE"));
        assert!(!is_method_allowed("CONNECT"));
        assert!(!is_method_allowed("get"));
    }
}
