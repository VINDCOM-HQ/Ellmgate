use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};

use crate::clock::{EidClock, EidStamp};
use crate::codec::{MAX_RANDOM, RANDOM_BYTES, random_from_bytes};
use crate::eid::Eid;
use crate::kind::EidKind;

static CLOCK: Mutex<EidClock> = Mutex::new(EidClock::new());
static FALLBACK_SEQUENCE: AtomicU64 = AtomicU64::new(0);

pub fn mint(kind: EidKind) -> Eid {
    let stamp = CLOCK
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .issue(wall_clock_ms());
    compose(kind, stamp, random_part())
}

pub fn mint_string(kind: EidKind) -> String {
    mint(kind).to_string()
}

pub fn compose(kind: EidKind, stamp: EidStamp, random: u128) -> Eid {
    Eid::from_stamp(kind, stamp, random & MAX_RANDOM)
}

fn wall_clock_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

fn random_part() -> u128 {
    let mut bytes = [0u8; RANDOM_BYTES];
    if getrandom::getrandom(&mut bytes).is_err() {
        fill_from_clock_and_sequence(&mut bytes);
    }
    random_from_bytes(&bytes)
}

fn fill_from_clock_and_sequence(bytes: &mut [u8; RANDOM_BYTES]) {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or(0);
    let sequence = FALLBACK_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let digest = Sha256::new()
        .chain_update(nanos.to_le_bytes())
        .chain_update(sequence.to_le_bytes())
        .chain_update(std::process::id().to_le_bytes())
        .finalize();
    bytes.copy_from_slice(&digest[..RANDOM_BYTES]);
}
