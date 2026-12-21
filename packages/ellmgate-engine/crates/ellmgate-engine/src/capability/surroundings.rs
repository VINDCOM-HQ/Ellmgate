use std::cell::RefCell;
use std::path::{Path, PathBuf};

use super::classes::{RepositoryCode, Resolution, ScriptTrust};
use super::resolve::{ProgramPin, identity, located, search_path, trusted_roots, under_root};
use super::scripts::{ScriptRead, read_script_text, resolve_in};

pub(crate) trait Surroundings {
    fn script(&self, path: &str) -> Option<String>;
    fn trust(&self, path: &str) -> ScriptTrust;
    fn resolve(&self, name: &str) -> Resolution;
    fn repository(&self, directory: Option<&str>) -> RepositoryCode;
    fn path_of(&self, path: &str) -> PathBuf {
        PathBuf::from(path)
    }
    fn git_alias(
        &self,
        context: &super::git::AliasContext,
        name: &str,
    ) -> super::git::ConfigLookup {
        let _ = (context, name);
        super::git::ConfigLookup {
            alias: super::git::AliasLookup::Missing,
            risky: Vec::new(),
        }
    }
}

#[cfg(test)]
pub(crate) struct Fixed<'a> {
    pub scripts: &'a dyn Fn(&str) -> Option<String>,
    pub trusted: &'a dyn Fn(&str) -> bool,
}

#[cfg(test)]
impl Surroundings for Fixed<'_> {
    fn script(&self, path: &str) -> Option<String> {
        (self.scripts)(path)
    }

    fn trust(&self, path: &str) -> ScriptTrust {
        if (self.trusted)(path) {
            ScriptTrust::CommittedBeforeSession
        } else {
            ScriptTrust::Other
        }
    }

    fn resolve(&self, _name: &str) -> Resolution {
        Resolution::ByName
    }

    fn repository(&self, _directory: Option<&str>) -> RepositoryCode {
        RepositoryCode::None
    }
}

enum Resolver {
    ByName,
    Search {
        path: std::ffi::OsString,
        roots: Vec<PathBuf>,
    },
}

pub(crate) struct Live<'a> {
    cwd: &'a str,
    session_id: &'a str,
    resolver: Resolver,
    read: RefCell<Vec<ScriptRead>>,
    programs: RefCell<Vec<ProgramPin>>,
}

pub(crate) struct Recorded {
    pub scripts: Vec<ScriptRead>,
    pub programs: Vec<ProgramPin>,
}

impl<'a> Live<'a> {
    pub(crate) fn new(session_id: &'a str, cwd: &'a str) -> Self {
        let resolver = if cfg!(test) {
            Resolver::ByName
        } else {
            Resolver::Search {
                path: search_path(),
                roots: trusted_roots(),
            }
        };
        Self {
            cwd,
            session_id,
            resolver,
            read: RefCell::new(Vec::new()),
            programs: RefCell::new(Vec::new()),
        }
    }

    pub(crate) fn recorded(self) -> Recorded {
        Recorded {
            scripts: self.read.into_inner(),
            programs: self.programs.into_inner(),
        }
    }

    fn search(&self, name: &str, path: &std::ffi::OsString, roots: &[PathBuf]) -> Resolution {
        let found = located(name, path);
        self.programs.borrow_mut().push(ProgramPin {
            name: name.to_string(),
            identity: found.as_deref().and_then(identity),
            path: found.clone().unwrap_or_default(),
        });
        let Some(found) = found else {
            return Resolution::ByName;
        };
        let shown = found.to_string_lossy().into_owned();
        if super::ledger::written(self.session_id, self.cwd, &shown) {
            Resolution::Written(shown)
        } else if under_root(&found, roots) {
            Resolution::Trusted(shown)
        } else {
            Resolution::Untrusted(shown)
        }
    }
}

impl Surroundings for Live<'_> {
    fn path_of(&self, path: &str) -> PathBuf {
        resolve_in(self.cwd, path)
    }

    fn git_alias(
        &self,
        context: &super::git::AliasContext,
        name: &str,
    ) -> super::git::ConfigLookup {
        super::git::alias(Path::new(self.cwd), context, name)
    }

    fn script(&self, path: &str) -> Option<String> {
        let resolved = resolve_in(self.cwd, path);
        let body = read_script_text(&resolved);
        self.read.borrow_mut().push((resolved, body.clone()));
        body
    }

    fn trust(&self, path: &str) -> ScriptTrust {
        if super::ledger::written(self.session_id, self.cwd, path) {
            return ScriptTrust::SessionWritten;
        }
        if committed_before_session(self.session_id, &resolve_in(self.cwd, path)) {
            ScriptTrust::CommittedBeforeSession
        } else {
            ScriptTrust::Other
        }
    }

    fn resolve(&self, name: &str) -> Resolution {
        #[cfg(test)]
        if let Some(found) = test_environment::resolution(self.session_id, name) {
            return found;
        }
        match &self.resolver {
            Resolver::ByName => Resolution::ByName,
            Resolver::Search { path, roots } => self.search(name, path, roots),
        }
    }

    fn repository(&self, directory: Option<&str>) -> RepositoryCode {
        #[cfg(test)]
        if let Some(code) = test_environment::repository(self.session_id) {
            return code;
        }
        let base = match directory {
            Some(directory) => resolve_in(self.cwd, directory),
            None => PathBuf::from(self.cwd),
        };
        super::repo_config::repository_code(&base)
    }
}

fn git_output(directory: &Path, args: &[&str]) -> Option<String> {
    let mut git = crate::tools::trusted_program::git_command().ok()?;
    let output = git
        .current_dir(directory)
        .args(args)
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn toplevel_key(directory: &Path) -> Option<(PathBuf, String)> {
    let top = super::repo_config::toplevel(directory)?;
    let key = super::ledger::normalise("", &top.to_string_lossy());
    Some((top, key))
}

pub(crate) fn begin_session(session_id: &str, cwd: &str) {
    let Some((top, key)) = toplevel_key(Path::new(cwd)) else {
        return;
    };
    if super::ledger::baseline(session_id, &key).is_none() {
        let head = git_output(&top, &["rev-parse", "--verify", "-q", "HEAD"]);
        super::ledger::set_baseline(session_id, &key, head);
    }
}

fn baseline_for(session_id: &str, directory: &Path) -> Option<String> {
    let (top, key) = toplevel_key(directory)?;
    if let Some(known) = super::ledger::baseline(session_id, &key) {
        return known;
    }
    let head = super::ledger::is_empty(session_id)
        .then(|| git_output(&top, &["rev-parse", "--verify", "-q", "HEAD"]))
        .flatten();
    super::ledger::set_baseline(session_id, &key, head.clone());
    head
}

fn committed_before_session(session_id: &str, path: &Path) -> bool {
    let (Some(directory), Some(name)) = (path.parent(), path.file_name().and_then(|n| n.to_str()))
    else {
        return false;
    };
    let Some(baseline) = baseline_for(session_id, directory) else {
        return false;
    };
    let Some(committed) = git_output(directory, &["ls-tree", &baseline, "--", name])
        .and_then(|listed| listed.split_whitespace().nth(2).map(str::to_string))
    else {
        return false;
    };
    git_output(directory, &["hash-object", "--no-filters", "--", name])
        .is_some_and(|working| working == committed)
}

pub(crate) fn tree_is_clean(session_id: &str, cwd: &str) -> bool {
    #[cfg(test)]
    if let Some(clean) = test_environment::tree_clean(session_id) {
        return clean;
    }
    let _ = session_id;
    let directory = Path::new(cwd);
    if super::repo_config::repository_code(directory) != RepositoryCode::None {
        return false;
    }
    git_output(
        directory,
        &[
            "status",
            "--porcelain",
            "--ignore-submodules",
            "--untracked-files=normal",
        ],
    )
    .is_some_and(|status| status.is_empty())
}

#[cfg(test)]
pub(crate) mod test_environment {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};

    use super::super::classes::{RepositoryCode, Resolution};

    #[derive(Debug, Clone, Default)]
    pub(crate) struct Environment {
        pub resolutions: Vec<(String, Resolution)>,
        pub repository: Option<RepositoryCode>,
        pub tree_clean: Option<bool>,
    }

    static ENVIRONMENTS: OnceLock<Mutex<HashMap<String, Environment>>> = OnceLock::new();

    fn with<T>(action: impl FnOnce(&mut HashMap<String, Environment>) -> T) -> T {
        let mut guard = ENVIRONMENTS
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        action(&mut guard)
    }

    pub(crate) fn set(session_id: &str, environment: Environment) {
        with(|map| map.insert(session_id.to_string(), environment));
    }

    pub(super) fn resolution(session_id: &str, name: &str) -> Option<Resolution> {
        with(|map| {
            map.get(session_id).and_then(|environment| {
                environment
                    .resolutions
                    .iter()
                    .find(|(candidate, _)| candidate == name)
                    .map(|(_, resolution)| resolution.clone())
            })
        })
    }

    pub(super) fn repository(session_id: &str) -> Option<RepositoryCode> {
        with(|map| {
            map.get(session_id)
                .and_then(|environment| environment.repository)
        })
    }

    pub(super) fn tree_clean(session_id: &str) -> Option<bool> {
        with(|map| {
            map.get(session_id)
                .and_then(|environment| environment.tree_clean)
        })
    }
}
