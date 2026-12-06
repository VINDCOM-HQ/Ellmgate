use std::fmt;

#[derive(Debug)]
pub struct StorageInputError(&'static str);

impl fmt::Display for StorageInputError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.0)
    }
}

impl std::error::Error for StorageInputError {}

pub(crate) fn input_error(message: &'static str) -> anyhow::Error {
    anyhow::Error::new(StorageInputError(message))
}

pub fn is_input_error(error: &anyhow::Error) -> bool {
    error.downcast_ref::<StorageInputError>().is_some()
        || error.chain().any(|cause| cause.is::<StorageInputError>())
}
