use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::{Mutex, OwnedSemaphorePermit, Semaphore};

pub type Permit = OwnedSemaphorePermit;

#[derive(Debug)]
struct Bucket {
    tokens: f64,
    capacity: f64,
    refill_per_sec: f64,
    last: Instant,
}

impl Bucket {
    fn new(rate_per_sec: u32) -> Self {
        let r = rate_per_sec as f64;
        Self {
            tokens: r,
            capacity: r,
            refill_per_sec: r,
            last: Instant::now(),
        }
    }

    fn try_take(&mut self, now: Instant) -> bool {
        let elapsed = now.duration_since(self.last).as_secs_f64();
        if elapsed > 0.0 {
            self.tokens = (self.tokens + elapsed * self.refill_per_sec).min(self.capacity);
            self.last = now;
        }
        if self.tokens >= 1.0 {
            self.tokens -= 1.0;
            true
        } else {
            false
        }
    }
}

#[derive(Clone)]
pub struct AcceptGate {
    semaphore: Arc<Semaphore>,
    bucket: Arc<Mutex<Bucket>>,
    dropped: Arc<AtomicU64>,
    last_drop_log_ms: Arc<AtomicU64>,
    start: Instant,
}

impl AcceptGate {
    pub fn new(max_connections: usize, rate_per_sec: u32) -> Self {
        Self {
            semaphore: Arc::new(Semaphore::new(max_connections)),
            bucket: Arc::new(Mutex::new(Bucket::new(rate_per_sec))),
            dropped: Arc::new(AtomicU64::new(0)),
            last_drop_log_ms: Arc::new(AtomicU64::new(0)),
            start: Instant::now(),
        }
    }

    pub async fn try_acquire(&self) -> Option<Permit> {
        let permit = Arc::clone(&self.semaphore).try_acquire_owned().ok()?;
        let now = Instant::now();
        let mut bucket = self.bucket.lock().await;
        if !bucket.try_take(now) {
            drop(permit);
            self.dropped.fetch_add(1, Ordering::Relaxed);
            return None;
        }
        drop(bucket);
        Some(permit)
    }

    #[cfg(test)]
    pub fn dropped_count(&self) -> u64 {
        self.dropped.load(Ordering::Relaxed)
    }

    pub fn claim_drop_log(&self) -> bool {
        let now_ms = self.start.elapsed().as_millis() as u64 + 1_000;
        let prev = self.last_drop_log_ms.load(Ordering::Relaxed);
        if prev != 0 && now_ms.saturating_sub(prev) < 1_000 {
            return false;
        }
        self.last_drop_log_ms
            .compare_exchange(prev, now_ms, Ordering::Relaxed, Ordering::Relaxed)
            .is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn concurrency_cap_returns_none_when_full() {
        let gate = AcceptGate::new(2, 1000);
        let p1 = gate.try_acquire().await.unwrap();
        let p2 = gate.try_acquire().await.unwrap();
        assert!(gate.try_acquire().await.is_none());
        drop(p1);
        assert!(gate.try_acquire().await.is_some());
        drop(p2);
    }

    #[tokio::test]
    async fn rate_limit_throttles() {
        let gate = AcceptGate::new(100, 2);
        let _a = gate.try_acquire().await.unwrap();
        let _b = gate.try_acquire().await.unwrap();
        assert!(gate.try_acquire().await.is_none());
        assert_eq!(gate.dropped_count(), 1);
    }

    #[tokio::test]
    async fn claim_drop_log_is_at_most_once_per_second() {
        let gate = AcceptGate::new(1, 1);
        let first = gate.claim_drop_log();
        assert!(first);
        let second = gate.claim_drop_log();
        assert!(
            !second,
            "two claims within the same second must not both succeed"
        );
    }
}
