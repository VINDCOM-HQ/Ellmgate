use serde_json::{Map, Value};
use std::collections::BTreeMap;

const UNCOMBINABLE: [&str; 1] = ["set-cookie"];

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ResponseHeaders(BTreeMap<String, String>);

impl ResponseHeaders {
    pub fn from_field_lines<I, N, V>(lines: I) -> Self
    where
        I: IntoIterator<Item = (N, V)>,
        N: AsRef<str>,
        V: AsRef<str>,
    {
        let combined = lines
            .into_iter()
            .filter_map(|(name, value)| {
                let name = name.as_ref().trim().to_ascii_lowercase();
                let combinable = !name.is_empty() && !UNCOMBINABLE.contains(&name.as_str());
                combinable.then(|| (name, value.as_ref().trim().to_string()))
            })
            .fold(BTreeMap::new(), |mut fields, (name, value)| {
                combine_into(&mut fields, name, value);
                fields
            });
        Self(combined)
    }

    pub fn get(&self, name: &str) -> Option<&str> {
        self.0.get(&name.to_ascii_lowercase()).map(String::as_str)
    }

    pub fn iter(&self) -> impl Iterator<Item = (&str, &str)> {
        self.0
            .iter()
            .map(|(name, value)| (name.as_str(), value.as_str()))
    }

    pub fn to_value(&self) -> Value {
        Value::Object(
            self.0
                .iter()
                .map(|(name, value)| (name.clone(), Value::String(value.clone())))
                .collect::<Map<String, Value>>(),
        )
    }
}

fn combine_into(fields: &mut BTreeMap<String, String>, name: String, value: String) {
    let existing = fields.entry(name).or_default();
    if value.is_empty() {
        return;
    }
    if !existing.is_empty() {
        existing.push_str(", ");
    }
    existing.push_str(&value);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn repeated_field_lines_are_combined_in_order_with_a_comma() {
        let headers = ResponseHeaders::from_field_lines([
            ("Link", "<https://api.example.com/p/2>; rel=\"next\""),
            ("content-type", "application/json"),
            ("link", "<https://api.example.com/p/9>; rel=\"last\""),
        ]);
        assert_eq!(
            headers.get("LINK"),
            Some(
                "<https://api.example.com/p/2>; rel=\"next\", <https://api.example.com/p/9>; rel=\"last\""
            )
        );
        assert_eq!(headers.get("Content-Type"), Some("application/json"));
    }

    #[test]
    fn names_are_case_insensitive_and_values_lose_surrounding_whitespace() {
        let headers = ResponseHeaders::from_field_lines([("X-Total", " 4 "), ("x-total", "5")]);
        assert_eq!(headers.to_value(), json!({ "x-total": "4, 5" }));
    }

    #[test]
    fn empty_field_lines_add_no_empty_list_members() {
        let headers = ResponseHeaders::from_field_lines([
            ("vary", ""),
            ("vary", "accept"),
            ("vary", ""),
            ("vary", "origin"),
        ]);
        assert_eq!(headers.get("vary"), Some("accept, origin"));
    }

    #[test]
    fn set_cookie_is_not_combined_and_is_left_out() {
        let headers = ResponseHeaders::from_field_lines([
            ("Set-Cookie", "a=1; Path=/"),
            ("Set-Cookie", "b=2; Path=/"),
            ("etag", "\"v1\""),
        ]);
        assert_eq!(headers.get("set-cookie"), None);
        assert_eq!(headers.to_value(), json!({ "etag": "\"v1\"" }));
    }
}
