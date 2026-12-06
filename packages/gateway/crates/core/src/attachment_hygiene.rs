use async_trait::async_trait;

use crate::error::Result;

#[async_trait]
pub trait AttachmentScanner: Send + Sync + 'static {
    async fn scan(&self, mime: &str, data: &[u8]) -> Result<()>;
}

pub struct NoOpScanner;

#[async_trait]
impl AttachmentScanner for NoOpScanner {
    async fn scan(&self, _mime: &str, _data: &[u8]) -> Result<()> {
        Ok(())
    }
}
