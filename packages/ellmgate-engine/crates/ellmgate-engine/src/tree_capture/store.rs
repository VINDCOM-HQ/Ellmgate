use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError};

use ellmgate_engine_store::{LockMode, StoreLock};

const EXCLUDES_FILE: &str = "ellmgate-snapshot-excludes";

const SNAPSHOT_EXCLUDES: &str = "\
.env
.env.*
!.env.example
!.env.sample
*.pem
*.key
*.p12
*.pfx
*.ppk
*.jks
*.keystore
*.tfstate
*.tfstate.*
id_rsa*
id_ed25519*
id_ecdsa*
id_dsa*
.npmrc
.pypirc
.netrc
.git-credentials
.docker/config.json
node_modules/
.pnpm-store/
.yarn/cache/
bower_components/
target/
dist/
build/
out/
.gradle/
.terraform/
.dart_tool/
.next/
.nuxt/
.svelte-kit/
.angular/
.astro/
.turbo/
.vercel/
.output/
.parcel-cache/
.cache/
__pycache__/
*.pyc
.venv/
venv/
.tox/
.mypy_cache/
.pytest_cache/
.ruff_cache/
coverage/
.nyc_output/
*.log
*.tmp
*.swp
.DS_Store
Thumbs.db
";

static STORE_LOCKS: LazyLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub(super) struct ShadowStore {
    store: PathBuf,
    worktree: PathBuf,
}

pub(super) struct Held {
    lock: Arc<Mutex<()>>,
    store: PathBuf,
}

pub(super) struct Guard<'a> {
    _process: MutexGuard<'a, ()>,
    _file: StoreLock,
}

impl Held {
    pub(super) fn guard(&self) -> Option<Guard<'_>> {
        let process = self.lock.lock().unwrap_or_else(PoisonError::into_inner);
        if let Err(error) = std::fs::create_dir_all(&self.store) {
            tracing::warn!(%error, "the snapshot store folder could not be created");
            return None;
        }
        match StoreLock::acquire(&self.store, LockMode::Exclusive) {
            Ok(file) => Some(Guard {
                _process: process,
                _file: file,
            }),
            Err(error) => {
                tracing::warn!(
                    code = error.code(),
                    "the snapshot store could not be locked"
                );
                None
            }
        }
    }
}

fn forward_slashes(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

impl ShadowStore {
    pub(super) fn new(store: PathBuf, worktree: PathBuf) -> Self {
        Self {
            store: dunce::simplified(&store).to_path_buf(),
            worktree: dunce::simplified(&worktree).to_path_buf(),
        }
    }

    pub(super) fn location(&self) -> &Path {
        &self.store
    }

    pub(super) fn worktree(&self) -> &Path {
        &self.worktree
    }

    pub(super) fn exclusive(&self) -> Held {
        let mut locks = STORE_LOCKS.lock().unwrap_or_else(PoisonError::into_inner);
        let lock = locks.entry(self.store.clone()).or_default().clone();
        Held {
            lock,
            store: self.store.clone(),
        }
    }

    pub(super) fn ready(&self) -> bool {
        if !self.store.join("HEAD").is_file() && !self.initialise() {
            return false;
        }
        self.write_excludes();
        true
    }

    fn initialise(&self) -> bool {
        if std::fs::create_dir_all(&self.store).is_err() {
            return false;
        }
        crate::tools::trusted_program::git_command()
            .and_then(|mut git| {
                git.args(["init", "--bare", "--quiet"])
                    .arg(&self.store)
                    .current_dir(&self.store)
                    .stdin(Stdio::null())
                    .output()
            })
            .is_ok_and(|output| output.status.success())
    }

    fn excludes_path(&self) -> PathBuf {
        self.store.join(EXCLUDES_FILE)
    }

    fn write_excludes(&self) {
        let path = self.excludes_path();
        let current = std::fs::read_to_string(&path).unwrap_or_default();
        if current != SNAPSHOT_EXCLUDES
            && let Err(error) = std::fs::write(&path, SNAPSHOT_EXCLUDES)
        {
            tracing::warn!(%error, "snapshot excludes could not be written");
        }
    }

    fn command(&self) -> std::io::Result<Command> {
        let mut git = crate::tools::trusted_program::git_command()?;
        git.arg("--literal-pathspecs")
            .args([
                "-c",
                "core.autocrlf=false",
                "-c",
                "core.safecrlf=false",
                "-c",
                "core.quotepath=false",
                "-c",
                "core.longpaths=true",
                "-c",
            ])
            .arg(format!(
                "core.excludesFile={}",
                forward_slashes(&self.excludes_path())
            ))
            .arg("--git-dir")
            .arg(&self.store)
            .arg("--work-tree")
            .arg(&self.worktree)
            .current_dir(&self.worktree);
        Ok(git)
    }

    pub(super) fn run(&self, args: &[&str]) -> Result<Vec<u8>, String> {
        self.run_fed(args, &[])
    }

    pub(super) fn run_fed(&self, args: &[&str], input: &[u8]) -> Result<Vec<u8>, String> {
        let mut child = self
            .command()
            .and_then(|mut git| {
                git.args(args)
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .spawn()
            })
            .map_err(|error| error.to_string())?;
        let stdin = child.stdin.take();
        let output = std::thread::scope(|scope| {
            scope.spawn(move || {
                if let Some(mut pipe) = stdin {
                    let _ = pipe.write_all(input);
                }
            });
            child.wait_with_output()
        })
        .map_err(|error| error.to_string())?;
        if output.status.success() {
            Ok(output.stdout)
        } else {
            let reason = String::from_utf8_lossy(&output.stderr).trim().to_string();
            Err(if reason.is_empty() {
                format!("git exited with {}", output.status)
            } else {
                reason
            })
        }
    }
}

pub(super) fn exclusion_lines() -> impl Iterator<Item = &'static str> {
    SNAPSHOT_EXCLUDES.lines()
}

#[cfg(test)]
pub(super) fn excludes() -> &'static str {
    SNAPSHOT_EXCLUDES
}
