use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use super::identity::{self, identity_roots};
use super::places::SYSTEM_EXCEPTIONS;
use super::sandbox::sandbox_list;
use super::{Category, Place, SandboxEntry, canonical, paths};

const PLACE_CACHE_LIMIT: usize = 64;

#[derive(Debug)]
pub(crate) struct Environment {
    pub os: &'static str,
    pub home: PathBuf,
    pub vars: HashMap<String, String>,
    pub ellmgate: Vec<PathBuf>,
    pub workspace: PathBuf,
    pub(super) protected: Vec<(Place, Category)>,
    pub(super) persistence: Vec<Place>,
    pub(super) sandbox: Vec<(SandboxEntry, Category)>,
    pub(super) exceptions: Vec<String>,
    pub(super) identity_roots: Vec<(String, Category)>,
    pub(super) bases: Mutex<HashMap<String, PathBuf>>,
}

impl Environment {
    pub(crate) fn new(
        os: &'static str,
        home: PathBuf,
        vars: HashMap<String, String>,
        ellmgate: Vec<PathBuf>,
        workspace: PathBuf,
    ) -> Self {
        let native = os == std::env::consts::OS;
        let canon = |path: &Path| {
            if native {
                canonical(path)
            } else {
                paths::lexical(path)
            }
        };
        let mut env = Self {
            os,
            home: canon(&home),
            vars,
            ellmgate: ellmgate.iter().map(|path| canon(path)).collect(),
            workspace: canon(&workspace),
            protected: Vec::new(),
            persistence: Vec::new(),
            sandbox: Vec::new(),
            exceptions: Vec::new(),
            identity_roots: Vec::new(),
            bases: Mutex::new(HashMap::new()),
        };
        let (raw, aliases) = env.protected_places();
        env.sandbox = sandbox_list(&raw);
        env.identity_roots = identity_roots(&env.sandbox);
        env.protected = raw
            .into_iter()
            .chain(aliases)
            .map(|(place, category)| (env.folded(place), category))
            .collect();
        env.exceptions = SYSTEM_EXCEPTIONS
            .iter()
            .map(|path| env.key(&env.canon(Path::new(path))))
            .collect();
        env.persistence = env
            .persistence_places()
            .into_iter()
            .map(|place| env.folded(place))
            .collect();
        env
    }

    pub(super) fn fold(&self, text: String) -> String {
        if self.folds_case() {
            text.to_lowercase()
        } else {
            text
        }
    }

    pub(super) fn folded(&self, place: Place) -> Place {
        match place {
            Place::Tree(path) => Place::Tree(self.fold(path)),
            Place::File(path) => Place::File(self.fold(path)),
            Place::Profile(path) => Place::Profile(self.fold(path)),
            Place::Segment(segment) => Place::Segment(segment),
        }
    }

    pub(crate) fn var(&self, name: &str) -> Option<&str> {
        self.vars
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
            .filter(|value| !value.trim().is_empty())
    }

    pub(crate) fn exact_var(&self, name: &str) -> Option<&str> {
        if self.windows() {
            return self.var(name);
        }
        self.vars
            .get(name)
            .map(String::as_str)
            .filter(|value| !value.trim().is_empty())
    }

    pub(crate) fn canon(&self, path: &Path) -> PathBuf {
        if self.os == std::env::consts::OS {
            canonical(path)
        } else {
            paths::lexical(path)
        }
    }

    pub(crate) fn windows(&self) -> bool {
        self.os == "windows"
    }

    pub(super) fn folds_case(&self) -> bool {
        matches!(self.os, "windows" | "macos")
    }

    pub(super) fn machine(&self) -> Option<&str> {
        self.var("COMPUTERNAME")
    }

    pub(crate) fn base(&self, raw: &str) -> PathBuf {
        let mut bases = self
            .bases
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(found) = bases.get(raw) {
            return found.clone();
        }
        let resolved = self.canon(Path::new(raw));
        if bases.len() < PLACE_CACHE_LIMIT {
            bases.insert(raw.to_string(), resolved.clone());
        }
        resolved
    }

    pub(crate) fn key(&self, path: &Path) -> String {
        self.fold(self.raw_key(path))
    }

    pub(super) fn raw_key(&self, path: &Path) -> String {
        let text = path.to_string_lossy().replace('\\', "/");
        let text = text
            .strip_prefix("//?/UNC/")
            .map(|rest| format!("//{rest}"))
            .or_else(|| text.strip_prefix("//?/").map(str::to_string))
            .unwrap_or(text);
        let trimmed = if text.len() > 1 {
            text.trim_end_matches('/').to_string()
        } else {
            text
        };
        if trimmed.len() == 2 && trimmed.ends_with(':') {
            format!("{trimmed}/")
        } else {
            trimmed
        }
    }

    pub(super) fn place_key(&self, path: &Path) -> String {
        self.raw_key(&self.canon(path))
    }

    pub(super) fn alias_key(&self, path: &Path) -> Option<String> {
        let name = path.file_name()?;
        let parent = path.parent()?;
        let alias = self.raw_key(&self.canon(parent).join(name));
        (alias != self.place_key(path)).then_some(alias)
    }

    pub(super) fn home_join(&self, relative: &str) -> String {
        self.place_key(&self.home.join(relative))
    }

    pub(super) fn same_file_as_protected(&self, target: &Path) -> identity::Verdict {
        identity::verdict(&self.identity_roots, target)
    }
}
