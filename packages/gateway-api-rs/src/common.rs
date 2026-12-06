use serde::{Deserialize, Serialize};

#[must_use]
pub fn is_false(value: &bool) -> bool {
    !*value
}

pub type Instant = chrono::DateTime<chrono::Utc>;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Data<T> {
    pub data: T,
}

impl<T> Data<T> {
    #[must_use]
    pub const fn of(data: T) -> Self {
        Self { data }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Page<T> {
    pub data: Vec<T>,
    pub next_cursor: Option<String>,
}

impl<T> Page<T> {
    #[must_use]
    pub const fn new(data: Vec<T>, next_cursor: Option<String>) -> Self {
        Self { data, next_cursor }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PageLimits {
    pub default: u32,
    pub max: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PageSizeOutOfRange {
    pub max: u32,
}

impl PageLimits {
    pub fn size(self, requested: Option<u32>) -> Result<u32, PageSizeOutOfRange> {
        match requested {
            None => Ok(self.default),
            Some(limit) if (1..=self.max).contains(&limit) => Ok(limit),
            Some(_) => Err(PageSizeOutOfRange { max: self.max }),
        }
    }
}
