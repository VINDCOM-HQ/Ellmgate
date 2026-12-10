use super::{ImageKind, probe};

pub(crate) fn png(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13];
    bytes.extend_from_slice(b"IHDR");
    bytes.extend_from_slice(&width.to_be_bytes());
    bytes.extend_from_slice(&height.to_be_bytes());
    bytes.extend_from_slice(&[8, 6, 0, 0, 0, 0, 0, 0, 0]);
    bytes
}

#[test]
fn png_jpeg_and_gif_sizes_are_read_from_their_headers() {
    let image = probe(png(640, 480), "a.png").unwrap();
    assert_eq!(
        (image.kind, image.width, image.height),
        (ImageKind::Png, 640, 480)
    );

    let jpeg = vec![
        0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xC0, 0x00, 0x11, 0x08, 0x01, 0x2C,
        0x02, 0x58, 0x03, 0x00, 0x00, 0x00,
    ];
    let image = probe(jpeg, "a.jpg").unwrap();
    assert_eq!(
        (image.kind, image.width, image.height),
        (ImageKind::Jpeg, 600, 300)
    );

    let mut gif = b"GIF89a".to_vec();
    gif.extend_from_slice(&[0x20, 0x00, 0x10, 0x00]);
    let image = probe(gif, "a.gif").unwrap();
    assert_eq!(
        (image.kind, image.width, image.height),
        (ImageKind::Gif, 32, 16)
    );
}

#[test]
fn other_formats_and_huge_images_are_refused_with_the_reference() {
    let error = probe(b"<svg/>".to_vec(), "logo.svg")
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("logo.svg") && error.contains("PNG"),
        "{error}"
    );
    let error = probe(png(10_000, 10_000), "big.png")
        .unwrap_err()
        .to_string();
    assert!(error.contains("megapixels"), "{error}");
    assert!(probe(png(0, 10), "zero.png").is_err());
}
