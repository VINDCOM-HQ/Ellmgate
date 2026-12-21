pub mod cost;
pub mod improvement;
pub mod labels;
pub mod sub_agents;
pub mod trigger;

#[cfg(test)]
#[path = "harness/cost_tests.rs"]
mod cost_tests;
#[cfg(test)]
#[path = "harness/improvement_tests.rs"]
mod improvement_tests;
#[cfg(test)]
#[path = "harness/labels_tests.rs"]
mod labels_tests;
#[cfg(test)]
#[path = "harness/sub_agents_tests.rs"]
mod sub_agents_tests;
#[cfg(test)]
#[path = "harness/trigger_tests.rs"]
mod trigger_tests;
