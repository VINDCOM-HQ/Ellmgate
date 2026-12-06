use crate::manifest::{Auth, HttpRequest, KeyLocation, Method};
use crate::template::{
    RenderMode, TemplateError, encode_uri_component, render_json, render_string,
};
use base64::Engine as _;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq)]
pub struct RenderedRequest {
    pub method: Method,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
}

impl RenderedRequest {
    pub fn header(&self, name: &str) -> Option<&str> {
        find_header(&self.headers, name)
    }
}

pub fn find_header<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value.as_str())
}

pub fn with_header(
    headers: &[(String, String)],
    name: &str,
    value: String,
) -> Vec<(String, String)> {
    headers
        .iter()
        .filter(|(key, _)| !key.eq_ignore_ascii_case(name))
        .cloned()
        .chain(std::iter::once((name.to_string(), value)))
        .collect()
}

pub fn make_context(
    input: Map<String, Value>,
    config: &BTreeMap<String, Value>,
    secrets: &Map<String, Value>,
) -> Value {
    json!({
        "input": Value::Object(input),
        "config": config,
        "secrets": Value::Object(secrets.clone()),
        "steps": {},
    })
}

pub fn build_request(
    request: &HttpRequest,
    context: &Value,
    inherited_auth: Option<&Auth>,
) -> Result<RenderedRequest, TemplateError> {
    let url = append_query(
        render_string(&request.url, context, RenderMode::Url)?,
        &request.query,
        context,
    )?;
    let headers = request
        .headers
        .iter()
        .try_fold(Vec::new(), |headers, (name, template)| {
            render_string(template, context, RenderMode::Header)
                .map(|value| with_header(&headers, name, value))
        })?;
    let (url, headers) = match request.auth.as_ref().or(inherited_auth) {
        Some(auth) => apply_auth(auth, url, headers, context)?,
        None => (url, headers),
    };
    let (body, headers) = match &request.body {
        Some(body) if request.method != Method::Get => {
            let rendered = serde_json::to_string(&render_json(body, context)?).unwrap_or_default();
            let headers = if find_header(&headers, "content-type").is_some() {
                headers
            } else {
                with_header(&headers, "Content-Type", String::from("application/json"))
            };
            (Some(rendered), headers)
        }
        _ => (None, headers),
    };
    Ok(RenderedRequest {
        method: request.method,
        url,
        headers,
        body,
    })
}

fn join_query(url: String, pairs: &[String]) -> String {
    if pairs.is_empty() {
        return url;
    }
    let separator = if url.contains('?') { "&" } else { "?" };
    format!("{url}{separator}{}", pairs.join("&"))
}

fn append_query(
    url: String,
    query: &BTreeMap<String, String>,
    context: &Value,
) -> Result<String, TemplateError> {
    let pairs = query
        .iter()
        .map(|(key, template)| {
            render_string(template, context, RenderMode::Url)
                .map(|value| format!("{}={value}", encode_uri_component(key)))
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok(join_query(url, &pairs))
}

fn apply_auth(
    auth: &Auth,
    url: String,
    headers: Vec<(String, String)>,
    context: &Value,
) -> Result<(String, Vec<(String, String)>), TemplateError> {
    let header = |template: &str| render_string(template, context, RenderMode::Header);
    Ok(match auth {
        Auth::Bearer { token } => {
            let value = format!("Bearer {}", header(token)?);
            (url, with_header(&headers, "Authorization", value))
        }
        Auth::Basic { username, password } => {
            let encoded = base64::engine::general_purpose::STANDARD.encode(format!(
                "{}:{}",
                header(username)?,
                header(password)?
            ));
            (
                url,
                with_header(&headers, "Authorization", format!("Basic {encoded}")),
            )
        }
        Auth::ApiKey {
            name,
            value,
            location: KeyLocation::Query,
        } => {
            let rendered = render_string(value, context, RenderMode::Url)?;
            let pair = format!("{}={rendered}", encode_uri_component(name));
            (join_query(url, &[pair]), headers)
        }
        Auth::ApiKey {
            name,
            value,
            location: KeyLocation::Header,
        } => {
            let rendered = header(value)?;
            (url, with_header(&headers, name, rendered))
        }
    })
}
