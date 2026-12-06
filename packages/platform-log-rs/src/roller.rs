use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime};

use tracing_subscriber::fmt::MakeWriter;

use crate::utc;

pub const MAX_FILE_BYTES: u64 = 10 * 1024 * 1024;
pub const MAX_ROTATED_FILES: usize = 10;
pub const MAX_AGE: Duration = Duration::from_secs(14 * 24 * 60 * 60);

const MAX_ROTATION_NAMES: u32 = 100;

pub(crate) fn move_without_replacing(from: &Path, to: &Path) -> io::Result<()> {
    match fs::hard_link(from, to) {
        Ok(()) => fs::remove_file(from),
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::AlreadyExists | io::ErrorKind::NotFound
            ) =>
        {
            Err(error)
        }
        Err(_) if to.symlink_metadata().is_ok() => {
            Err(io::Error::from(io::ErrorKind::AlreadyExists))
        }
        Err(_) => fs::rename(from, to),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Retention {
    pub max_file_bytes: u64,
    pub max_rotated_files: usize,
    pub max_age: Duration,
}

impl Default for Retention {
    fn default() -> Self {
        Self {
            max_file_bytes: MAX_FILE_BYTES,
            max_rotated_files: MAX_ROTATED_FILES,
            max_age: MAX_AGE,
        }
    }
}

struct Active {
    file: File,
    bytes: u64,
    day: u64,
}

pub struct SizedRoller {
    dir: PathBuf,
    file_name: String,
    retention: Retention,
    active: Mutex<Option<Active>>,
}

impl SizedRoller {
    pub fn open(dir: &Path, file_name: &str, retention: Retention) -> io::Result<Self> {
        fs::create_dir_all(dir)?;
        let roller = Self {
            dir: dir.to_path_buf(),
            file_name: file_name.to_string(),
            retention,
            active: Mutex::new(None),
        };
        let now = SystemTime::now();
        let stale = fs::metadata(roller.active_path())
            .ok()
            .filter(|metadata| {
                metadata.len() >= retention.max_file_bytes
                    || metadata
                        .modified()
                        .is_ok_and(|modified| utc::epoch_day(modified) != utc::epoch_day(now))
            })
            .is_some();
        if stale {
            roller.rotate_existing(now);
        }
        roller.prune(now);
        let opened = roller.open_active(now)?;
        *roller.lock() = Some(opened);
        Ok(roller)
    }

    #[must_use]
    pub fn active_path(&self) -> PathBuf {
        self.dir.join(&self.file_name)
    }

    fn lock(&self) -> MutexGuard<'_, Option<Active>> {
        self.active
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn open_active(&self, now: SystemTime) -> io::Result<Active> {
        let mut options = OpenOptions::new();
        options.create(true).append(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let file = options.open(self.active_path())?;
        let bytes = file.metadata().map(|metadata| metadata.len()).unwrap_or(0);
        Ok(Active {
            file,
            bytes,
            day: utc::epoch_day(now),
        })
    }

    fn rotated_prefix(&self) -> String {
        format!("{}.", self.file_name)
    }

    fn rotate_existing(&self, now: SystemTime) {
        let base = self
            .dir
            .join(format!("{}{}", self.rotated_prefix(), utc::file_stamp(now)));
        let active = self.active_path();
        for attempt in 0..MAX_ROTATION_NAMES {
            let candidate = match attempt {
                0 => base.clone(),
                n => PathBuf::from(format!("{}.{n}", base.display())),
            };
            match move_without_replacing(&active, &candidate) {
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                _ => return,
            }
        }
    }

    fn rotated_files(&self) -> Vec<(PathBuf, String, Option<SystemTime>)> {
        let prefix = self.rotated_prefix();
        let Ok(entries) = fs::read_dir(&self.dir) else {
            return Vec::new();
        };
        let mut files: Vec<(PathBuf, String, Option<SystemTime>)> = entries
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().to_str()?.to_string();
                let is_file = entry.file_type().is_ok_and(|kind| kind.is_file());
                (is_file && name.starts_with(&prefix)).then(|| {
                    let modified = entry.metadata().and_then(|meta| meta.modified()).ok();
                    (entry.path(), name, modified)
                })
            })
            .collect();
        files.sort_by(|a, b| a.2.cmp(&b.2).then_with(|| a.1.cmp(&b.1)));
        files
    }

    fn prune(&self, now: SystemTime) {
        let files = self.rotated_files();
        let expired = |modified: &Option<SystemTime>| {
            modified
                .and_then(|time| now.duration_since(time).ok())
                .is_some_and(|age| age > self.retention.max_age)
        };
        let excess = files.len().saturating_sub(self.retention.max_rotated_files);
        for (index, (path, _, modified)) in files.iter().enumerate() {
            if index < excess || expired(modified) {
                let _ = fs::remove_file(path);
            }
        }
    }

    fn roll_if_due(&self, active: &mut Option<Active>, incoming: u64, now: SystemTime) {
        let due = active.as_ref().is_some_and(|current| {
            (current.bytes > 0
                && current.bytes.saturating_add(incoming) > self.retention.max_file_bytes)
                || current.day != utc::epoch_day(now)
        });
        if due {
            if let Some(current) = active.take() {
                let _ = current.file.sync_all();
            }
            self.rotate_existing(now);
            self.prune(now);
        }
        if active.is_none() {
            *active = self.open_active(now).ok();
        }
    }

    pub fn append(&self, data: &[u8]) -> io::Result<usize> {
        self.write_record(data)
    }

    fn write_record(&self, data: &[u8]) -> io::Result<usize> {
        let now = SystemTime::now();
        let incoming = u64::try_from(data.len()).unwrap_or(u64::MAX);
        let mut active = self.lock();
        self.roll_if_due(&mut active, incoming, now);
        let current = active
            .as_mut()
            .ok_or_else(|| io::Error::other("log file unavailable"))?;
        current.file.write_all(data)?;
        current.bytes = current.bytes.saturating_add(incoming);
        Ok(data.len())
    }
}

pub struct RollerWriter<'a> {
    roller: &'a SizedRoller,
}

impl Write for RollerWriter<'_> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.roller.write_record(data)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl<'a> MakeWriter<'a> for SizedRoller {
    type Writer = RollerWriter<'a>;

    fn make_writer(&'a self) -> Self::Writer {
        RollerWriter { roller: self }
    }
}

#[cfg(test)]
#[path = "roller_tests.rs"]
mod tests;
