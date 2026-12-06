use axum::http::HeaderMap;

pub use ellmgate_engine_api::version::WORKSPACE_HEADER;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct InvalidWorkspace;

pub fn decode(raw: &str) -> Result<String, InvalidWorkspace> {
    let bytes = percent_decode(raw.as_bytes())?;
    let path = String::from_utf8(bytes).map_err(|_| InvalidWorkspace)?;
    if path.contains('\0') || path.chars().any(char::is_control) {
        return Err(InvalidWorkspace);
    }
    if !is_absolute(&path) || has_parent_segment(&path) {
        return Err(InvalidWorkspace);
    }
    Ok(path)
}

pub(crate) fn from_headers(headers: &HeaderMap) -> Result<Option<String>, InvalidWorkspace> {
    match headers.get(WORKSPACE_HEADER) {
        None => Ok(None),
        Some(value) => {
            let raw = value.to_str().map_err(|_| InvalidWorkspace)?;
            decode(raw).map(Some)
        }
    }
}

pub fn encode(path: &str) -> String {
    path.bytes()
        .map(|byte| match byte {
            b'A'..=b'Z'
            | b'a'..=b'z'
            | b'0'..=b'9'
            | b'-'
            | b'_'
            | b'.'
            | b'!'
            | b'~'
            | b'*'
            | b'\''
            | b'('
            | b')' => char::from(byte).to_string(),
            other => format!("%{other:02X}"),
        })
        .collect()
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn percent_decode(input: &[u8]) -> Result<Vec<u8>, InvalidWorkspace> {
    let mut output = Vec::with_capacity(input.len());
    let mut index = 0;
    while index < input.len() {
        match input[index] {
            b'%' => {
                let high = input.get(index + 1).copied().and_then(hex_value);
                let low = input.get(index + 2).copied().and_then(hex_value);
                match (high, low) {
                    (Some(high), Some(low)) => output.push(high * 16 + low),
                    _ => return Err(InvalidWorkspace),
                }
                index += 3;
            }
            byte => {
                output.push(byte);
                index += 1;
            }
        }
    }
    Ok(output)
}

fn is_absolute(path: &str) -> bool {
    let bytes = path.as_bytes();
    let unix = bytes.first() == Some(&b'/');
    let drive = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'/' | b'\\');
    let unc = path.starts_with("\\\\");
    unix || drive || unc
}

fn has_parent_segment(path: &str) -> bool {
    path.split(['/', '\\']).any(|segment| segment == "..")
}

#[cfg(test)]
#[path = "workspace_header_tests.rs"]
mod tests;
