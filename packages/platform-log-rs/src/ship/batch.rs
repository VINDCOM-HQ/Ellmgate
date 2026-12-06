use serde::Serialize;

use super::ids::uuid_v7;
use super::record::ShippedLog;

#[derive(Serialize)]
struct Envelope<'a> {
    entries: &'a [ShippedLog],
}

#[derive(Debug)]
pub(crate) struct Batch {
    records: Vec<ShippedLog>,
    key: String,
    body: Vec<u8>,
}

impl Batch {
    pub(crate) fn new(records: Vec<ShippedLog>) -> Option<Self> {
        if records.is_empty() {
            return None;
        }
        let body = serde_json::to_vec(&Envelope { entries: &records }).ok()?;
        Some(Self {
            records,
            key: uuid_v7()?,
            body,
        })
    }

    pub(crate) fn len(&self) -> usize {
        self.records.len()
    }

    pub(crate) fn key(&self) -> &str {
        &self.key
    }

    pub(crate) fn body(&self) -> &[u8] {
        &self.body
    }

    pub(crate) fn split(self) -> Option<(Batch, Batch)> {
        if self.records.len() < 2 {
            return None;
        }
        let mut first = self.records;
        let second = first.split_off(first.len() / 2);
        Some((Batch::new(first)?, Batch::new(second)?))
    }
}

#[cfg(test)]
#[path = "batch_tests.rs"]
mod tests;
