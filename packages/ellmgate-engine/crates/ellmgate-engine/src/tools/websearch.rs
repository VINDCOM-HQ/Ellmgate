use std::time::Duration;

use ellmgate_gateway_api::web::{SearchCategory, TimeRange, WebSearchRequest, WebSearchResponse};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use super::web_gateway::{WebService, block_on, call, whole_number};
use super::{ToolContext, ToolResult};
use crate::gateway::Endpoint;

pub const DESCRIPTION: &str = include_str!("../../assets/tools/websearch.txt");

pub const PARAMETERS: &str = r##"{"type":"object","properties":{"query":{"type":"string","description":"The search query"},"numResults":{"type":"integer","minimum":1,"maximum":20,"description":"Number of results to return (default 8, max 20)"},"category":{"type":"string","enum":["general","news","science","it"],"description":"Search category: news for current events, it for programming, science for research. Defaults to general."},"timeRange":{"type":"string","enum":["day","week","month","year"],"description":"Only return results published within this period"},"language":{"type":"string","description":"Result language as a language code, for example en or en-AU"},"page":{"type":"integer","minimum":1,"maximum":5,"description":"Results page to return (default 1)"}},"required":["query"],"additionalProperties":false}"##;

const SEARCH_TIMEOUT: Duration = Duration::from_secs(90);

pub fn description() -> String {
    let iso = crate::clock::iso8601_millis(crate::clock::now_ms());
    let date = iso.get(..10).unwrap_or("").to_string();
    DESCRIPTION.replace("{{date}}", &date)
}

pub fn parameters() -> Value {
    serde_json::from_str(PARAMETERS).unwrap_or_else(|_| json!({ "type": "object" }))
}

fn provided<'a>(args: &'a Value, key: &str) -> Option<&'a Value> {
    args.get(key).filter(|value| !value.is_null())
}

fn text_field(args: &Value, key: &str) -> anyhow::Result<Option<String>> {
    provided(args, key)
        .map(|value| {
            value
                .as_str()
                .map(str::to_string)
                .ok_or_else(|| anyhow::anyhow!("{key} must be a string"))
        })
        .transpose()
}

fn choice_field<Choice: DeserializeOwned>(
    args: &Value,
    key: &str,
    allowed: &str,
) -> anyhow::Result<Option<Choice>> {
    text_field(args, key)?
        .map(|text| {
            serde_json::from_value(Value::String(text))
                .map_err(|_| anyhow::anyhow!("{key} must be one of {allowed}"))
        })
        .transpose()
}

fn count_field(args: &Value, key: &str) -> anyhow::Result<Option<u32>> {
    provided(args, key)
        .map(|value| {
            whole_number(value)
                .and_then(|number| u32::try_from(number).ok())
                .ok_or_else(|| anyhow::anyhow!("{key} must be a whole number"))
        })
        .transpose()
}

pub(crate) fn search_body(args: &Value) -> anyhow::Result<WebSearchRequest> {
    let query = provided(args, "query")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|query| !query.is_empty())
        .ok_or_else(|| anyhow::anyhow!("query is required"))?;
    Ok(WebSearchRequest {
        query: query.to_string(),
        num_results: count_field(args, "numResults")?,
        category: choice_field::<SearchCategory>(args, "category", "general, news, science or it")?,
        time_range: choice_field::<TimeRange>(args, "timeRange", "day, week, month or year")?,
        language: text_field(args, "language")?,
        page: count_field(args, "page")?,
        include_content: None,
    })
}

pub(crate) fn execute_with(
    args: &Value,
    resolve: &dyn Fn() -> Option<Endpoint>,
) -> anyhow::Result<ToolResult> {
    let body = search_body(args)?;
    let response: WebSearchResponse =
        block_on(call(resolve, WebService::Search, &body, SEARCH_TIMEOUT))?;
    Ok(ToolResult {
        title: format!("Web search: {}", body.query),
        output: response.text,
        metadata: None,
    })
}

pub fn execute(args: &Value, _ctx: &ToolContext) -> anyhow::Result<ToolResult> {
    execute_with(args, &crate::gateway::endpoint)
}
