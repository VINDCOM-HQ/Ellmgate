use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::Path;
use std::sync::{PoisonError, RwLock, RwLockReadGuard, RwLockWriteGuard};

const STRIPES: usize = 64;

static LOCKS: [RwLock<()>; STRIPES] = [const { RwLock::new(()) }; STRIPES];

fn stripe(path: &Path) -> &'static RwLock<()> {
    let mut hasher = DefaultHasher::new();
    path.hash(&mut hasher);
    let index = usize::try_from(hasher.finish() % STRIPES as u64).unwrap_or_default();
    &LOCKS[index]
}

pub(crate) fn reading(path: &Path) -> RwLockReadGuard<'static, ()> {
    stripe(path).read().unwrap_or_else(PoisonError::into_inner)
}

pub(crate) fn writing(path: &Path) -> RwLockWriteGuard<'static, ()> {
    stripe(path).write().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
#[path = "record_locks_tests.rs"]
mod tests;
