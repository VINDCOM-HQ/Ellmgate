use axum::http::HeaderMap;

use ed25519_dalek::Signature;

use crate::wire_format::canonical_b64url;

pub const DEVICE_CERT_HEADER: &str = "x-ellmgate-device-cert";
pub const DEVICE_ASSERTION_HEADER: &str = "x-ellmgate-device-assertion";
const MAX_CERT_HEADER_LEN: usize = 24 * 1024;
const MAX_ASSERTION_HEADER_LEN: usize = 256;
const NONCE_BYTES: usize = 16;
const SIGNATURE_BYTES: usize = 64;
const MAX_SAFE_TIMESTAMP: u64 = (1 << 53) - 1;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedAssertion {
    pub ts: u64,
    pub nonce: String,
    pub signature: Signature,
}

#[derive(Debug)]
pub enum DeviceHeaders<'a> {
    Absent,
    Malformed,
    Present {
        cert: &'a str,
        assertion: ParsedAssertion,
    },
}

fn timestamp(value: &str) -> Option<u64> {
    let digits = !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit());
    let canonical = value == "0" || !value.starts_with('0');
    if !digits || !canonical {
        return None;
    }
    value
        .parse::<u64>()
        .ok()
        .filter(|ts| *ts <= MAX_SAFE_TIMESTAMP)
}

#[must_use]
pub fn parse_assertion(value: &str) -> Option<ParsedAssertion> {
    if value.len() > MAX_ASSERTION_HEADER_LEN {
        return None;
    }
    let mut parts = value.split('.');
    let (Some(ts), Some(nonce), Some(signature), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return None;
    };
    canonical_b64url::<NONCE_BYTES>(nonce)?;
    let signature = canonical_b64url::<SIGNATURE_BYTES>(signature)?;
    Some(ParsedAssertion {
        ts: timestamp(ts)?,
        nonce: nonce.to_string(),
        signature: Signature::from_bytes(&signature),
    })
}

enum Single<'a> {
    Missing,
    Invalid,
    Value(&'a str),
}

fn single<'a>(headers: &'a HeaderMap, name: &str, max_len: usize) -> Single<'a> {
    let mut values = headers.get_all(name).iter();
    let (Some(first), None) = (values.next(), values.next()) else {
        return if headers.contains_key(name) {
            Single::Invalid
        } else {
            Single::Missing
        };
    };
    match first.to_str() {
        Ok(text) if !text.is_empty() && text.len() <= max_len => Single::Value(text),
        _ => Single::Invalid,
    }
}

#[must_use]
pub fn read(headers: &HeaderMap) -> DeviceHeaders<'_> {
    let cert = single(headers, DEVICE_CERT_HEADER, MAX_CERT_HEADER_LEN);
    let assertion = single(headers, DEVICE_ASSERTION_HEADER, MAX_ASSERTION_HEADER_LEN);
    match (cert, assertion) {
        (Single::Missing, Single::Missing) => DeviceHeaders::Absent,
        (Single::Value(cert), Single::Value(assertion)) => match parse_assertion(assertion) {
            Some(assertion) => DeviceHeaders::Present { cert, assertion },
            None => DeviceHeaders::Malformed,
        },
        _ => DeviceHeaders::Malformed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ASSERTION: &str = "1800000000.kJGSk5SVlpeYmZqbnJ2enw.dfKpL2I4Kme501zhO107Ub-OfJVCgbETo0HMuK8H5UPJAqvH5ABpQwM6dAa1gPnvLLwP8hJ2Hmq--oVijEavBQ";

    fn map(pairs: &[(&'static str, &str)]) -> HeaderMap {
        let mut headers = HeaderMap::new();
        for (name, value) in pairs {
            if let Ok(value) = value.parse() {
                headers.append(*name, value);
            }
        }
        headers
    }

    #[test]
    fn no_device_headers_are_absent() {
        assert!(matches!(read(&HeaderMap::new()), DeviceHeaders::Absent));
    }

    #[test]
    fn any_partial_duplicated_or_empty_set_is_malformed() {
        for headers in [
            map(&[(DEVICE_CERT_HEADER, "a.b.c")]),
            map(&[(DEVICE_ASSERTION_HEADER, ASSERTION)]),
            map(&[
                (DEVICE_CERT_HEADER, ""),
                (DEVICE_ASSERTION_HEADER, ASSERTION),
            ]),
            map(&[
                (DEVICE_CERT_HEADER, "a.b.c"),
                (DEVICE_ASSERTION_HEADER, ASSERTION),
                (DEVICE_ASSERTION_HEADER, ASSERTION),
            ]),
            map(&[
                (DEVICE_CERT_HEADER, "a.b.c"),
                (DEVICE_ASSERTION_HEADER, "1.2.3"),
            ]),
        ] {
            assert!(matches!(read(&headers), DeviceHeaders::Malformed));
        }
    }

    #[test]
    fn an_oversized_certificate_header_is_malformed() {
        let oversized = "a".repeat(MAX_CERT_HEADER_LEN + 1);
        let headers = map(&[
            (DEVICE_CERT_HEADER, oversized.as_str()),
            (DEVICE_ASSERTION_HEADER, ASSERTION),
        ]);
        assert!(matches!(read(&headers), DeviceHeaders::Malformed));
    }

    #[test]
    fn a_complete_set_is_present() {
        let headers = map(&[
            (DEVICE_CERT_HEADER, "a.b.c"),
            (DEVICE_ASSERTION_HEADER, ASSERTION),
        ]);
        assert!(matches!(read(&headers), DeviceHeaders::Present { .. }));
    }
}
