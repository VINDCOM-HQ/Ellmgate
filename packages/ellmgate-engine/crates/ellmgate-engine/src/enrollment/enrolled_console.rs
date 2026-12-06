use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::console_url::is_canonical;

const POINTER_FILE: &str = "enrollment-console.json";
const MAX_POINTER_BYTES: u64 = 4096;
const POINTER_VERSION: u8 = 1;

#[derive(Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Pointer {
    v: u8,
    console_url: String,
}

#[cfg(not(any(test, feature = "testing")))]
fn pointer_dir() -> Option<PathBuf> {
    Some(crate::storage::data_dir())
}

#[cfg(all(feature = "testing", not(test)))]
fn pointer_dir() -> Option<PathBuf> {
    Some(crate::test_store::process_root("enrolled-console"))
}

#[cfg(test)]
thread_local! {
    static TEST_POINTER_DIR: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
fn pointer_dir() -> Option<PathBuf> {
    TEST_POINTER_DIR.with(|dir| dir.borrow().clone())
}

#[cfg(test)]
pub(crate) fn use_test_pointer_dir(dir: Option<PathBuf>) {
    TEST_POINTER_DIR.with(|slot| *slot.borrow_mut() = dir);
}

fn read_pointer_in(dir: &Path) -> Option<String> {
    let file = std::fs::File::open(dir.join(POINTER_FILE)).ok()?;
    let mut raw = Vec::new();
    file.take(MAX_POINTER_BYTES + 1)
        .read_to_end(&mut raw)
        .ok()?;
    if u64::try_from(raw.len()).map_or(true, |length| length > MAX_POINTER_BYTES) {
        return None;
    }
    let pointer: Pointer = serde_json::from_slice(&raw).ok()?;
    (pointer.v == POINTER_VERSION && is_canonical(&pointer.console_url))
        .then_some(pointer.console_url)
}

fn write_pointer_in(dir: &Path, console_url: &str) -> anyhow::Result<()> {
    if !is_canonical(console_url) {
        anyhow::bail!("the enrolled console URL is not canonical");
    }
    std::fs::create_dir_all(dir)?;
    let target = dir.join(POINTER_FILE);
    if std::fs::symlink_metadata(&target).is_ok_and(|meta| meta.file_type().is_symlink()) {
        anyhow::bail!("refusing to replace a symbolic link");
    }
    let mut random = [0u8; 8];
    getrandom::getrandom(&mut random)?;
    let temp = dir.join(format!(".{POINTER_FILE}.{}.tmp", hex::encode(random)));
    let body = serde_json::to_vec(&Pointer {
        v: POINTER_VERSION,
        console_url: console_url.to_string(),
    })?;
    let written = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp)
        .and_then(|mut file| {
            file.write_all(&body)?;
            file.sync_all()
        });
    if let Err(error) = written.and_then(|()| std::fs::rename(&temp, &target)) {
        let _ = std::fs::remove_file(&temp);
        return Err(error.into());
    }
    crate::provision::secure_file_mode(&target);
    Ok(())
}

fn remove_pointer_in(dir: &Path, console_url: &str) -> anyhow::Result<()> {
    if read_pointer_in(dir).as_deref() != Some(console_url) {
        return Ok(());
    }
    match std::fs::remove_file(dir.join(POINTER_FILE)) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.into()),
        _ => Ok(()),
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct FileStamp {
    identity: (u64, u64),
    length: u64,
    modified: std::time::SystemTime,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct PointerStamp {
    dir: PathBuf,
    file: Option<FileStamp>,
}

fn pointer_stamp(dir: &Path) -> Option<PointerStamp> {
    let path = dir.join(POINTER_FILE);
    let file = match std::fs::metadata(&path) {
        Ok(metadata) => Some(FileStamp {
            identity: crate::tools::path_guard::file_identity(&path).ok()?,
            length: metadata.len(),
            modified: metadata.modified().ok()?,
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return None,
    };
    Some(PointerStamp {
        dir: dir.to_path_buf(),
        file,
    })
}

type PointerCache = Mutex<Option<(PointerStamp, Option<String>)>>;

fn pointer_cache() -> &'static PointerCache {
    static CACHE: OnceLock<PointerCache> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

fn invalidate_pointer_cache() {
    if let Ok(mut cache) = pointer_cache().lock() {
        *cache = None;
    }
}

fn read_pointer_cached(cache: &PointerCache, dir: &Path) -> Option<String> {
    let Some(stamp) = pointer_stamp(dir) else {
        return read_pointer_in(dir);
    };
    let Ok(mut cache) = cache.lock() else {
        return read_pointer_in(dir);
    };
    if let Some((seen, value)) = cache.as_ref()
        && *seen == stamp
    {
        return value.clone();
    }
    let value = read_pointer_in(dir);
    *cache = Some((stamp, value.clone()));
    value
}

pub(crate) fn user_enrolled_console() -> Option<String> {
    pointer_dir().and_then(|dir| read_pointer_cached(pointer_cache(), &dir))
}

pub(crate) fn remember_user_console(console_url: &str) -> anyhow::Result<()> {
    let dir = pointer_dir().ok_or_else(|| anyhow::anyhow!("no data directory"))?;
    let written = write_pointer_in(&dir, console_url);
    invalidate_pointer_cache();
    written
}

pub(crate) fn forget_user_console(console_url: &str) -> anyhow::Result<()> {
    let removed = match pointer_dir() {
        Some(dir) => remove_pointer_in(&dir, console_url),
        None => Ok(()),
    };
    invalidate_pointer_cache();
    removed
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct UnusablePolicy;

type PolicyConsole = Result<Option<String>, UnusablePolicy>;

const POLICY_CACHE_TTL: Duration = Duration::from_secs(30);

type Cached<T> = Mutex<Option<(Instant, T)>>;

fn policy_cache() -> &'static Cached<PolicyConsole> {
    static CACHE: OnceLock<Cached<PolicyConsole>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

fn cached_policy_console(read: impl FnOnce() -> PolicyConsole, now: Instant) -> PolicyConsole {
    let Ok(mut cache) = policy_cache().lock() else {
        return read();
    };
    if let Some((at, value)) = cache.as_ref()
        && now.saturating_duration_since(*at) < POLICY_CACHE_TTL
    {
        return value.clone();
    }
    let value = read();
    *cache = Some((now, value.clone()));
    value
}

#[cfg(not(test))]
fn read_policy_console() -> PolicyConsole {
    super::policy::read_unscoped_machine_policy()
        .map(|policy| policy.map(|policy| policy.console_url))
        .map_err(|_| UnusablePolicy)
}

#[cfg(not(test))]
pub(crate) fn machine_policy_console() -> PolicyConsole {
    cached_policy_console(read_policy_console, Instant::now())
}

#[cfg(test)]
thread_local! {
    static TEST_POLICY: std::cell::RefCell<PolicyConsole> = const { std::cell::RefCell::new(Ok(None)) };
}

#[cfg(test)]
pub(crate) fn use_test_policy_console(value: PolicyConsole) {
    TEST_POLICY.with(|slot| *slot.borrow_mut() = value);
}

#[cfg(test)]
pub(crate) fn machine_policy_console() -> PolicyConsole {
    TEST_POLICY.with(|slot| slot.borrow().clone())
}

pub(crate) fn managed_without_configuration() -> bool {
    machine_policy_console().map_or(true, |console| console.is_some())
        || user_enrolled_console().is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let mut random = [0u8; 8];
        getrandom::getrandom(&mut random).expect("random");
        std::env::temp_dir().join(format!(
            "ellmgate-pointer-{label}-{}-{}",
            std::process::id(),
            hex::encode(random)
        ))
    }

    #[test]
    fn the_user_enrolled_console_round_trips_and_is_removed_only_for_its_console() {
        let dir = temp_dir("roundtrip");
        assert_eq!(read_pointer_in(&dir), None);
        write_pointer_in(&dir, "https://console.example.com").expect("write");
        assert_eq!(
            read_pointer_in(&dir).as_deref(),
            Some("https://console.example.com")
        );
        remove_pointer_in(&dir, "https://other.example.com").expect("other");
        assert!(read_pointer_in(&dir).is_some());
        remove_pointer_in(&dir, "https://console.example.com").expect("remove");
        assert_eq!(read_pointer_in(&dir), None);
        assert!(write_pointer_in(&dir, "https://Console.example.com/").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_pointer_written_by_another_process_is_seen_on_the_next_read() {
        let dir = temp_dir("out-of-band");
        std::fs::create_dir_all(&dir).expect("dir");
        let cache: PointerCache = Mutex::new(None);
        assert_eq!(read_pointer_cached(&cache, &dir), None);
        write_pointer_in(&dir, "https://console.example.com").expect("write");
        assert_eq!(
            read_pointer_cached(&cache, &dir).as_deref(),
            Some("https://console.example.com")
        );
        write_pointer_in(&dir, "https://other-console.example.com").expect("rewrite");
        assert_eq!(
            read_pointer_cached(&cache, &dir).as_deref(),
            Some("https://other-console.example.com")
        );
        remove_pointer_in(&dir, "https://other-console.example.com").expect("remove");
        assert_eq!(read_pointer_cached(&cache, &dir), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_same_length_rewrite_of_the_pointer_is_seen() {
        let dir = temp_dir("same-length");
        std::fs::create_dir_all(&dir).expect("dir");
        let cache: PointerCache = Mutex::new(None);
        write_pointer_in(&dir, "http://localhost:5000").expect("write");
        assert_eq!(
            read_pointer_cached(&cache, &dir).as_deref(),
            Some("http://localhost:5000")
        );
        let before = pointer_stamp(&dir).expect("stamp");
        write_pointer_in(&dir, "http://127.0.0.1:5000").expect("rewrite");
        let after = pointer_stamp(&dir).expect("stamp");
        assert_eq!(
            before.file.as_ref().map(|file| file.length),
            after.file.as_ref().map(|file| file.length)
        );
        assert_ne!(
            before.file.map(|file| file.identity),
            after.file.map(|file| file.identity)
        );
        assert_eq!(
            read_pointer_cached(&cache, &dir).as_deref(),
            Some("http://127.0.0.1:5000")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_malformed_or_oversized_pointer_is_ignored() {
        let dir = temp_dir("malformed");
        std::fs::create_dir_all(&dir).expect("dir");
        for body in [
            String::from("{not json"),
            String::from(r#"{"v":1,"consoleUrl":"https://console.example.com","x":1}"#),
            String::from(r#"{"v":2,"consoleUrl":"https://console.example.com"}"#),
            String::from(r#"{"v":1,"consoleUrl":"https://Console.example.com"}"#),
            format!(
                r#"{{"v":1,"consoleUrl":"https://console.example.com/{}"}}"#,
                "a".repeat(5000)
            ),
        ] {
            std::fs::write(dir.join(POINTER_FILE), body).expect("seed");
            assert_eq!(read_pointer_in(&dir), None);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_policy_console_is_cached_for_a_short_while_only() {
        let start = Instant::now();
        let mut reads = 0;
        let mut read = |value: PolicyConsole| {
            reads += 1;
            value
        };
        if let Ok(mut cache) = policy_cache().lock() {
            *cache = None;
        }
        let first = cached_policy_console(
            || read(Ok(Some(String::from("https://a.example.com")))),
            start,
        );
        let cached =
            cached_policy_console(|| read(Err(UnusablePolicy)), start + Duration::from_secs(5));
        assert_eq!(first, cached);
        let refreshed = cached_policy_console(
            || read(Err(UnusablePolicy)),
            start + POLICY_CACHE_TTL + Duration::from_secs(1),
        );
        assert_eq!(refreshed, Err(UnusablePolicy));
        assert_eq!(reads, 2);
        if let Ok(mut cache) = policy_cache().lock() {
            *cache = None;
        }
    }

    #[test]
    fn tests_never_read_the_real_profile_or_machine_policy() {
        use_test_pointer_dir(None);
        use_test_policy_console(Ok(None));
        assert!(!managed_without_configuration());
        use_test_policy_console(Err(UnusablePolicy));
        assert!(managed_without_configuration());
        use_test_policy_console(Ok(None));
        assert!(remember_user_console("https://console.example.com").is_err());
        assert!(forget_user_console("https://console.example.com").is_ok());
    }
}
