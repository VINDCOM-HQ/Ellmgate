mod checks;
mod guard;
mod refusal;
mod scratch;
mod token;

pub use guard::{check_removal_target, remove_dir_all_checked};
pub use refusal::{Refusal, RemovalRefused, refusal_of};
pub use scratch::{SCRATCH_MARKER_FILE, ScratchDir, remove_scratch_dir, remove_scratch_dir_in};

#[cfg(test)]
mod test_support;
