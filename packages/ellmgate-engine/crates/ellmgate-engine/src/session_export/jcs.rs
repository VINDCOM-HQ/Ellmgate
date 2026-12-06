use serde_json::Value;

const MAX_DEPTH: usize = 256;

fn write_string(out: &mut String, text: &str) -> Result<(), String> {
    let encoded = serde_json::to_string(text).map_err(|error| error.to_string())?;
    out.push_str(&encoded);
    Ok(())
}

fn write_number(out: &mut String, number: &serde_json::Number) -> Result<(), String> {
    if let Some(unsigned) = number.as_u64() {
        out.push_str(&unsigned.to_string());
        return Ok(());
    }
    if let Some(signed) = number.as_i64() {
        out.push_str(&signed.to_string());
        return Ok(());
    }
    Err(String::from(
        "non-integer numbers are not part of the bundle format",
    ))
}

fn compare_utf16(left: &str, right: &str) -> std::cmp::Ordering {
    left.encode_utf16().cmp(right.encode_utf16())
}

fn write_value(out: &mut String, value: &Value, depth: usize) -> Result<(), String> {
    if depth > MAX_DEPTH {
        return Err(String::from("value nesting is too deep to canonicalise"));
    }
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(flag) => out.push_str(if *flag { "true" } else { "false" }),
        Value::Number(number) => write_number(out, number)?,
        Value::String(text) => write_string(out, text)?,
        Value::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                write_value(out, item, depth + 1)?;
            }
            out.push(']');
        }
        Value::Object(map) => {
            let mut entries: Vec<(&String, &Value)> = map.iter().collect();
            entries.sort_by(|(left, _), (right, _)| compare_utf16(left, right));
            out.push('{');
            for (index, (key, entry)) in entries.into_iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                write_string(out, key)?;
                out.push(':');
                write_value(out, entry, depth + 1)?;
            }
            out.push('}');
        }
    }
    Ok(())
}

pub(crate) fn canonicalize(value: &Value) -> Result<String, String> {
    let mut out = String::new();
    write_value(&mut out, value, 0)?;
    Ok(out)
}

#[cfg(test)]
pub(crate) fn sha256_hex(text: &str) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(text.as_bytes()))
}
