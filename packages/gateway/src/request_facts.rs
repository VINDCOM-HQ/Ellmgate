use std::net::SocketAddr;

use axum::http::{HeaderMap, Uri};
use ipnet::IpNet;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequestFacts<'a> {
    pub peer_trusted: bool,
    pub access_token: Option<PresentedToken<'a>>,
    pub htu: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenScheme {
    Bearer,
    Dpop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PresentedToken<'a> {
    pub scheme: TokenScheme,
    pub token: &'a str,
}

fn scheme_of(name: &str) -> Option<TokenScheme> {
    if name.eq_ignore_ascii_case("bearer") {
        Some(TokenScheme::Bearer)
    } else if name.eq_ignore_ascii_case("dpop") {
        Some(TokenScheme::Dpop)
    } else {
        None
    }
}

#[must_use]
pub fn presented_token(headers: &HeaderMap) -> Option<PresentedToken<'_>> {
    let mut values = headers.get_all(axum::http::header::AUTHORIZATION).iter();
    let raw = values.next()?.to_str().ok()?;
    if values.next().is_some() {
        return None;
    }
    let (name, token) = raw.split_once(' ')?;
    let scheme = scheme_of(name)?;
    let token = token.trim_start_matches(' ');
    (!token.is_empty() && !token.contains(' ')).then_some(PresentedToken { scheme, token })
}

#[must_use]
pub fn bearer_token(headers: &HeaderMap) -> Option<&str> {
    presented_token(headers)
        .filter(|presented| presented.scheme == TokenScheme::Bearer)
        .map(|presented| presented.token)
}

#[must_use]
pub fn peer_is_trusted(peer: Option<SocketAddr>, trusted_proxies: &[IpNet]) -> bool {
    peer.is_some_and(|peer| trusted_proxies.iter().any(|net| net.contains(&peer.ip())))
}

impl<'a> RequestFacts<'a> {
    #[must_use]
    pub fn read(
        uri: &Uri,
        headers: &'a HeaderMap,
        peer: Option<SocketAddr>,
        trusted_proxies: &[IpNet],
    ) -> Self {
        Self::from_listener(uri, headers, peer, trusted_proxies, false)
    }

    pub(crate) fn from_listener(
        uri: &Uri,
        headers: &'a HeaderMap,
        peer: Option<SocketAddr>,
        trusted_proxies: &[IpNet],
        direct_tls: bool,
    ) -> Self {
        let peer_trusted = peer_is_trusted(peer, trusted_proxies);
        Self {
            peer_trusted,
            access_token: presented_token(headers),
            htu: crate::dpop::reconstruct_listener_htu(uri, headers, peer_trusted, direct_tls),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
        let mut map = HeaderMap::new();
        for (name, value) in pairs {
            if let Ok(value) = value.parse() {
                map.insert(*name, value);
            }
        }
        map
    }

    fn proxies() -> Vec<IpNet> {
        "10.0.0.0/8"
            .parse()
            .map(|net| vec![net])
            .unwrap_or_default()
    }

    #[test]
    fn only_a_bearer_authorization_yields_a_token() {
        assert_eq!(
            bearer_token(&headers(&[("authorization", "Bearer abc")])),
            Some("abc")
        );
        assert_eq!(
            bearer_token(&headers(&[("authorization", "bearer abc")])),
            Some("abc")
        );
        assert_eq!(
            bearer_token(&headers(&[("authorization", "Basic abc")])),
            None
        );
        assert_eq!(bearer_token(&HeaderMap::new()), None);
        assert_eq!(
            bearer_token(&headers(&[("authorization", "DPoP abc")])),
            None
        );
    }

    #[test]
    fn the_authorization_scheme_is_read_case_insensitively() {
        for (value, scheme) in [
            ("Bearer abc", TokenScheme::Bearer),
            ("BEARER abc", TokenScheme::Bearer),
            ("DPoP abc", TokenScheme::Dpop),
            ("dpop abc", TokenScheme::Dpop),
        ] {
            assert_eq!(
                presented_token(&headers(&[("authorization", value)])),
                Some(PresentedToken {
                    scheme,
                    token: "abc"
                }),
                "{value}"
            );
        }
    }

    #[test]
    fn a_malformed_or_repeated_authorization_yields_no_token() {
        for value in ["Basic abc", "DPoP", "DPoP ", "Bearer a b", "DPoPabc"] {
            assert_eq!(
                presented_token(&headers(&[("authorization", value)])),
                None,
                "{value}"
            );
        }
        let mut repeated = HeaderMap::new();
        repeated.append(
            axum::http::header::AUTHORIZATION,
            axum::http::HeaderValue::from_static("Bearer one"),
        );
        repeated.append(
            axum::http::header::AUTHORIZATION,
            axum::http::HeaderValue::from_static("DPoP two"),
        );
        assert_eq!(presented_token(&repeated), None);
    }

    #[test]
    fn forwarded_headers_shape_the_htu_only_behind_a_trusted_proxy() {
        let uri: Uri = "/api/v1/chat?x=1".parse().unwrap_or_default();
        let map = headers(&[
            ("host", "gateway.internal"),
            ("x-forwarded-host", "gw.example.com"),
            ("x-forwarded-proto", "https"),
            ("authorization", "Bearer token"),
        ]);
        let trusted_peer = "10.1.2.3:443".parse().ok();
        let outside_peer = "203.0.113.9:443".parse().ok();
        let trusted = RequestFacts::read(&uri, &map, trusted_peer, &proxies());
        assert!(trusted.peer_trusted);
        assert_eq!(trusted.htu, "https://gw.example.com/api/v1/chat");
        assert_eq!(
            trusted.access_token.map(|presented| presented.token),
            Some("token")
        );
        let outside = RequestFacts::read(&uri, &map, outside_peer, &proxies());
        assert!(!outside.peer_trusted);
        assert_eq!(outside.htu, "http://gateway.internal/api/v1/chat");
        assert!(!RequestFacts::read(&uri, &map, None, &proxies()).peer_trusted);
    }

    #[test]
    fn a_direct_request_from_a_trusted_address_without_forwarded_headers_is_http() {
        let uri: Uri = "/v1/chat/completions".parse().unwrap_or_default();
        let map = headers(&[("host", "localhost:8787")]);
        let loopback: Vec<IpNet> = "127.0.0.0/8"
            .parse()
            .map(|net| vec![net])
            .unwrap_or_default();
        let facts = RequestFacts::read(&uri, &map, "127.0.0.1:50000".parse().ok(), &loopback);
        assert!(facts.peer_trusted);
        assert_eq!(facts.htu, "http://localhost:8787/v1/chat/completions");
    }
}
