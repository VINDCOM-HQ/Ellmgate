use std::cmp::Ordering;

use super::message::canonical_htu;

const COMPONENT_SAFE: &[u8] = b"-_.!~*'()";

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn form_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        let byte = bytes[index];
        let escaped = (byte == b'%')
            .then(|| {
                let high = hex_value(*bytes.get(index + 1)?)?;
                let low = hex_value(*bytes.get(index + 2)?)?;
                Some((high << 4) | low)
            })
            .flatten();
        match (byte, escaped) {
            (_, Some(value)) => {
                decoded.push(value);
                index += 3;
            }
            (b'+', None) => {
                decoded.push(b' ');
                index += 1;
            }
            (other, None) => {
                decoded.push(other);
                index += 1;
            }
        }
    }
    String::from_utf8_lossy(&decoded).into_owned()
}

fn component_encode(value: &str) -> String {
    value
        .bytes()
        .map(|byte| {
            if byte.is_ascii_alphanumeric() || COMPONENT_SAFE.contains(&byte) {
                char::from(byte).to_string()
            } else {
                format!("%{byte:02X}")
            }
        })
        .collect()
}

fn utf16_order(left: &str, right: &str) -> Ordering {
    left.encode_utf16().cmp(right.encode_utf16())
}

#[must_use]
pub fn canonical_query(raw: &str) -> Option<String> {
    let mut params: Vec<(String, String)> = raw
        .split('&')
        .filter(|piece| !piece.is_empty())
        .map(|piece| {
            let (key, value) = piece.split_once('=').unwrap_or((piece, ""));
            (form_decode(key), form_decode(value))
        })
        .collect();
    params.sort_by(|left, right| {
        utf16_order(&left.0, &right.0).then_with(|| utf16_order(&left.1, &right.1))
    });
    let repeated = params.windows(2).any(|pair| pair[0].0 == pair[1].0);
    (!repeated).then(|| {
        params
            .iter()
            .map(|(key, value)| format!("{}={}", component_encode(key), component_encode(value)))
            .collect::<Vec<_>>()
            .join("&")
    })
}

#[must_use]
pub fn bound_htu(htu: &str, query: Option<&str>) -> Option<String> {
    let bare = canonical_htu(htu);
    match query.map(canonical_query) {
        Some(None) => None,
        Some(Some(canonical)) if !canonical.is_empty() => Some(format!("{bare}?{canonical}")),
        _ => Some(bare),
    }
}

#[cfg(test)]
#[path = "canonical_query_tests.rs"]
mod tests;
