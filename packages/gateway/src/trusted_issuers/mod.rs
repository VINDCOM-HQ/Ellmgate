pub mod anchor;
pub mod discovery;
pub mod error;
pub(crate) mod fetch;
pub mod jwks_cache;
pub mod model;
pub mod registry;
pub mod signature;
pub mod signed_document;
pub mod source;
pub mod sync;

#[cfg(any(test, feature = "testing"))]
pub mod test_signer;

#[cfg(test)]
pub(crate) mod test_support;

#[cfg(test)]
#[path = "sync_tests.rs"]
mod sync_tests;

#[cfg(test)]
#[path = "signature_tests.rs"]
mod signature_tests;

#[cfg(test)]
#[path = "retry_after_tests.rs"]
mod retry_after_tests;

#[cfg(test)]
#[path = "anchor_publish_tests.rs"]
mod anchor_publish_tests;

#[cfg(test)]
#[path = "community_default_tests.rs"]
mod community_default_tests;

#[cfg(test)]
#[path = "refused_token_refresh_tests.rs"]
mod refused_token_refresh_tests;
