use std::collections::VecDeque;

use super::record::{record_bytes, ShippedLog};

pub const BATCH_ENVELOPE_BYTES: usize = 14;

#[derive(Debug)]
pub struct BoundedQueue {
    items: VecDeque<ShippedLog>,
    capacity: usize,
}

impl BoundedQueue {
    pub fn new(capacity: usize) -> Self {
        Self {
            items: VecDeque::new(),
            capacity: capacity.max(1),
        }
    }

    pub fn len(&self) -> usize {
        self.items.len()
    }

    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    pub fn push(&mut self, record: ShippedLog) -> u64 {
        let dropped = if self.items.len() >= self.capacity {
            self.items.pop_front();
            1
        } else {
            0
        };
        self.items.push_back(record);
        dropped
    }

    pub fn take_batch(&mut self, max: usize) -> Vec<ShippedLog> {
        let count = max.min(self.items.len());
        self.items.drain(..count).collect()
    }

    pub fn take_within(&mut self, max_entries: usize, max_bytes: usize) -> Vec<ShippedLog> {
        let mut size = BATCH_ENVELOPE_BYTES;
        let mut count = 0usize;
        for record in self.items.iter().take(max_entries) {
            let added = record_bytes(record).saturating_add(usize::from(count > 0));
            if count > 0 && size.saturating_add(added) > max_bytes {
                break;
            }
            size = size.saturating_add(added);
            count += 1;
        }
        self.items.drain(..count).collect()
    }

    pub fn clear(&mut self) {
        self.items.clear();
    }
}

#[cfg(test)]
#[path = "queue_tests.rs"]
mod tests;
