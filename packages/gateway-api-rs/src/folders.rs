use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::common::{Instant, PageLimits, PageSizeOutOfRange, is_false};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct FolderView {
    pub id: Uuid,
    pub name: String,
    pub created_at: Instant,
    #[serde(default, skip_serializing_if = "is_false")]
    pub sealed_content_unavailable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FolderRequest {
    pub name: String,
}

pub const FOLDER_PAGE: PageLimits = PageLimits {
    default: 100,
    max: 200,
};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FolderListQuery {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(
        feature = "schema",
        schemars(range(min = 1, max = 200), extend("default" = 100))
    )]
    pub limit: Option<u32>,
}

impl FolderListQuery {
    pub fn page_size(&self) -> Result<u32, PageSizeOutOfRange> {
        FOLDER_PAGE.size(self.limit)
    }
}
