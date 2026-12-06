use crate::api_errors::{ApiError, ApiResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PageSize {
    pub(crate) default: usize,
    pub(crate) maximum: usize,
}

impl PageSize {
    pub(crate) const fn new(default: usize, maximum: usize) -> Self {
        Self { default, maximum }
    }

    pub(crate) fn of(self, requested: Option<usize>) -> ApiResult<usize> {
        match requested {
            None => Ok(self.default),
            Some(limit) if (1..=self.maximum).contains(&limit) => Ok(limit),
            Some(_) => Err(ApiError::invalid_request(
                "limit",
                &format!("Use a page size from 1 to {}", self.maximum),
            )),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::PageSize;

    const SIZE: PageSize = PageSize::new(50, 200);

    #[test]
    fn a_missing_limit_takes_the_default() {
        assert_eq!(SIZE.of(None).ok(), Some(50));
    }

    #[test]
    fn a_limit_inside_the_range_is_kept() {
        assert_eq!(SIZE.of(Some(1)).ok(), Some(1));
        assert_eq!(SIZE.of(Some(200)).ok(), Some(200));
    }

    #[test]
    fn a_limit_outside_the_range_is_refused_not_clamped() {
        assert!(SIZE.of(Some(0)).is_err());
        assert!(SIZE.of(Some(201)).is_err());
    }
}
