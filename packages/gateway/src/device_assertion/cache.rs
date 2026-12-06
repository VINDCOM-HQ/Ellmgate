use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use moka::future::Cache;
use sha2::{Digest, Sha256};

use super::cert::VerifiedCert;
use super::metrics;
use crate::trusted_issuers::signature::{CLOCK_SKEW_SECONDS, MAX_LIFETIME_SECONDS};

const CAPACITY: u64 = 50_000;

type CacheKey = (u64, [u8; 32]);

#[derive(Clone)]
pub struct CertCache {
    entries: Cache<CacheKey, Arc<VerifiedCert>>,
    hits: Arc<AtomicU64>,
}

impl Default for CertCache {
    fn default() -> Self {
        Self::new()
    }
}

fn key(generation: u64, header: &str) -> CacheKey {
    (generation, Sha256::digest(header.as_bytes()).into())
}

impl CertCache {
    #[must_use]
    pub fn new() -> Self {
        Self {
            entries: Cache::builder()
                .max_capacity(CAPACITY)
                .time_to_live(Duration::from_secs(
                    MAX_LIFETIME_SECONDS + CLOCK_SKEW_SECONDS,
                ))
                .build(),
            hits: Arc::new(AtomicU64::new(0)),
        }
    }

    #[must_use]
    pub fn hits(&self) -> u64 {
        self.hits.load(Ordering::Relaxed)
    }

    pub async fn get(&self, generation: u64, header: &str) -> Option<Arc<VerifiedCert>> {
        let found = self.entries.get(&key(generation, header)).await;
        if found.is_some() {
            self.hits.fetch_add(1, Ordering::Relaxed);
            metrics::cert_cache_hit();
        } else {
            metrics::cert_cache_miss();
        }
        found
    }

    pub async fn insert(&self, generation: u64, header: &str, cert: Arc<VerifiedCert>) {
        self.entries.insert(key(generation, header), cert).await;
    }
}
