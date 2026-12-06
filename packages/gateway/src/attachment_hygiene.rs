use std::sync::Arc;

pub use gateway_core::attachment_hygiene::{AttachmentScanner, NoOpScanner};

pub fn strip_image_metadata(mime: &str, data: &[u8]) -> Vec<u8> {
    match mime {
        "image/jpeg" | "image/jpg" => strip_jpeg(data).unwrap_or_else(|| data.to_vec()),
        "image/png" => strip_png(data).unwrap_or_else(|| data.to_vec()),
        _ => data.to_vec(),
    }
}

fn strip_jpeg(data: &[u8]) -> Option<Vec<u8>> {
    use img_parts::jpeg::Jpeg;
    use img_parts::{ImageEXIF, ImageICC};
    let mut img = Jpeg::from_bytes(bytes::Bytes::copy_from_slice(data)).ok()?;
    img.set_exif(None);
    img.set_icc_profile(None);
    let out = img.encoder().bytes();
    Some(out.to_vec())
}

fn strip_png(data: &[u8]) -> Option<Vec<u8>> {
    use img_parts::png::Png;
    use img_parts::{ImageEXIF, ImageICC};
    let mut img = Png::from_bytes(bytes::Bytes::copy_from_slice(data)).ok()?;
    img.set_exif(None);
    img.set_icc_profile(None);
    let out = img.encoder().bytes();
    Some(out.to_vec())
}

pub fn build_scanner() -> Result<Arc<dyn AttachmentScanner>, reqwest::Error> {
    (crate::extensions::current().attachment_scanner)()
}

#[cfg(test)]
#[path = "attachment_hygiene_tests.rs"]
mod tests;
