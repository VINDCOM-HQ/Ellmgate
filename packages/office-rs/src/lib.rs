pub mod assets;
mod chart;
pub mod error;
mod flow;
pub mod format;
pub mod package;
pub mod provenance;
pub mod read;
pub mod render;
pub mod write;
pub mod xml;

#[cfg(test)]
#[path = "fixtures_test.rs"]
mod testkit;

pub use assets::{Assets, NoAssets};
pub use error::{OfficeError, Result};
pub use format::Format;
pub use read::{ReadOptions, read_view};
pub use render::{RenderInput, render_input};
pub use write::{Finding, Written, create, edit, referenced_files};
