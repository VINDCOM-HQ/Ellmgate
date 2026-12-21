pub(crate) mod block;
pub(crate) mod block_record;
pub(crate) mod fields;
pub(crate) mod harness;
pub(crate) mod input;
pub(crate) mod message;
pub(crate) mod resources;
pub(crate) mod session;
pub(crate) mod trigger_result;
pub(crate) mod usage;

#[cfg(test)]
#[path = "tests.rs"]
mod tests;

#[cfg(test)]
#[path = "resources_tests.rs"]
mod resources_tests;

#[cfg(test)]
#[path = "harness_tests.rs"]
mod harness_tests;

#[cfg(test)]
#[path = "usage_tests.rs"]
mod usage_tests;

#[cfg(test)]
#[path = "trigger_result_tests.rs"]
mod trigger_result_tests;
