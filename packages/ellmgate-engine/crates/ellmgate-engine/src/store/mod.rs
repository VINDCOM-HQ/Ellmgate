pub(crate) mod codec;
pub(crate) mod error;
pub(crate) mod live_trees;
pub(crate) mod repository;
pub(crate) mod sqlite;
pub(crate) mod turn_lease;

pub(crate) use error::{RepoError, RepoResult};
pub(crate) use repository::{ForkRequest, Repository, StoredSession, Truncate};

pub(crate) fn workspace_of(directory: &str) -> String {
    crate::project::resolve_project_id(directory)
}

#[cfg(test)]
#[path = "process_tests.rs"]
mod process_tests;

#[cfg(test)]
#[path = "support_tests.rs"]
pub(crate) mod test_support;
