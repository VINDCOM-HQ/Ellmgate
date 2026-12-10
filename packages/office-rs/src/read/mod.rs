mod docx;
mod pdf;
mod pptx;
pub(crate) mod range;
mod view;
mod xlsx;

use crate::error::Result;
use crate::format::Format;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ReadOptions {
    pub range: Option<String>,
    pub max_lines: Option<usize>,
}

pub fn read_view(format: Format, bytes: &[u8], options: &ReadOptions) -> Result<String> {
    match format {
        Format::Docx => docx::view(bytes, options),
        Format::Xlsx => xlsx::view(bytes, options),
        Format::Pptx => pptx::view(bytes, options),
        Format::Pdf => pdf::view(bytes, options),
    }
}
