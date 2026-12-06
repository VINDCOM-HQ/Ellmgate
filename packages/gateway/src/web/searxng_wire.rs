use serde::Deserialize;

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
pub struct SearxngResponse {
    pub results: Vec<SearxngResult>,
    #[serde(default)]
    pub unresponsive_engines: Vec<UnresponsiveEngine>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearxngResult {
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub engines: Vec<String>,
    #[serde(default)]
    pub published_date: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(untagged)]
pub enum UnresponsiveEngine {
    Pair(String, String),
    Name(String),
}

impl UnresponsiveEngine {
    #[must_use]
    pub fn into_name(self) -> String {
        match self {
            Self::Pair(name, _) | Self::Name(name) => name,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
pub struct SearxngConfig {
    #[serde(default)]
    pub engines: Vec<SearxngEngine>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct SearxngEngine {
    pub name: String,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub categories: Vec<String>,
}
