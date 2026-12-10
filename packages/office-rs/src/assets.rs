use crate::error::{OfficeError, Result};

const MAX_IMAGE_BYTES: usize = 50 * 1024 * 1024;
const MAX_IMAGE_PIXELS: u64 = 40_000_000;

pub trait Assets {
    fn load(&self, reference: &str) -> Result<Vec<u8>>;
}

pub struct NoAssets;

impl Assets for NoAssets {
    fn load(&self, reference: &str) -> Result<Vec<u8>> {
        Err(OfficeError::Unsupported(format!(
            "images cannot be loaded here, so {reference} was not added"
        )))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ImageKind {
    Png,
    Jpeg,
    Gif,
}

impl ImageKind {
    pub(crate) fn extension(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpeg",
            Self::Gif => "gif",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Image {
    pub bytes: Vec<u8>,
    pub kind: ImageKind,
    pub width: u32,
    pub height: u32,
}

fn be16(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from(u16::from_be_bytes([
        *bytes.get(at)?,
        *bytes.get(at + 1)?,
    ])))
}

fn le16(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from(u16::from_le_bytes([
        *bytes.get(at)?,
        *bytes.get(at + 1)?,
    ])))
}

fn be32(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes([
        *bytes.get(at)?,
        *bytes.get(at + 1)?,
        *bytes.get(at + 2)?,
        *bytes.get(at + 3)?,
    ]))
}

fn jpeg_size(bytes: &[u8]) -> Option<(u32, u32)> {
    let mut at = 2;
    while at + 9 < bytes.len() {
        if bytes[at] != 0xFF {
            return None;
        }
        let marker = bytes[at + 1];
        if marker == 0xFF {
            at += 1;
            continue;
        }
        let length = usize::try_from(be16(bytes, at + 2)?).ok()?;
        let is_frame = (0xC0..=0xCF).contains(&marker) && !matches!(marker, 0xC4 | 0xC8 | 0xCC);
        if is_frame {
            return Some((be16(bytes, at + 7)?, be16(bytes, at + 5)?));
        }
        at += 2 + length;
    }
    None
}

pub(crate) fn probe(bytes: Vec<u8>, reference: &str) -> Result<Image> {
    let refuse = |detail: &str| OfficeError::Invalid(format!("{reference}: {detail}"));
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(refuse("the image is larger than 50 MiB"));
    }
    let (kind, size) = if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        (ImageKind::Png, be32(&bytes, 16).zip(be32(&bytes, 20)))
    } else if bytes.starts_with(&[0xFF, 0xD8]) {
        (ImageKind::Jpeg, jpeg_size(&bytes))
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        (ImageKind::Gif, le16(&bytes, 6).zip(le16(&bytes, 8)))
    } else {
        return Err(refuse("only PNG, JPEG and GIF images can be placed"));
    };
    let (width, height) = size
        .filter(|(width, height)| *width > 0 && *height > 0)
        .ok_or_else(|| refuse("the image header could not be read"))?;
    if u64::from(width) * u64::from(height) > MAX_IMAGE_PIXELS {
        return Err(refuse("the image has more than 40 megapixels"));
    }
    Ok(Image {
        bytes,
        kind,
        width,
        height,
    })
}

#[cfg(test)]
#[path = "assets_tests.rs"]
pub(crate) mod tests;
