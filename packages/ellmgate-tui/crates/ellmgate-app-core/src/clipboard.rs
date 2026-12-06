const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn base64(input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(ALPHABET[((triple >> 18) & 0x3f) as usize] as char);
        out.push(ALPHABET[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            ALPHABET[((triple >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            ALPHABET[(triple & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

pub const MAX_CLIPBOARD_BYTES: usize = 1024 * 1024;
const MAX_OSC52_BYTES: usize = 4096;

thread_local! {
    static NATIVE_CLIPBOARD: std::cell::RefCell<Option<arboard::Clipboard>> = const { std::cell::RefCell::new(None) };
}

#[derive(Debug, PartialEq)]
pub struct CopyOutcome {
    pub native: bool,
    pub bytes: usize,
    pub truncated: bool,
}

impl CopyOutcome {
    pub fn message(&self) -> String {
        let action = if self.native {
            "copied"
        } else {
            "copy sent to terminal (OSC 52)"
        };
        let limit = if self.truncated {
            " · truncated; use /export for full text"
        } else {
            ""
        };
        format!("{action} · {} bytes{limit}", self.bytes)
    }
}

pub fn copy_to_clipboard(
    text: &str,
    output: &mut impl std::io::Write,
) -> std::io::Result<CopyOutcome> {
    let remote = ["SSH_TTY", "SSH_CONNECTION", "SSH_CLIENT"]
        .iter()
        .any(|name| std::env::var_os(name).is_some());
    copy_with(
        text,
        remote,
        |prepared| {
            NATIVE_CLIPBOARD.with(|slot| {
                let mut slot = slot.borrow_mut();
                if slot.is_none() {
                    *slot = arboard::Clipboard::new().ok();
                }
                slot.as_mut()
                    .is_some_and(|clipboard| clipboard.set_text(prepared).is_ok())
            })
        },
        output,
    )
}

fn copy_with(
    text: &str,
    remote: bool,
    native: impl FnOnce(String) -> bool,
    output: &mut impl std::io::Write,
) -> std::io::Result<CopyOutcome> {
    let (prepared, truncated) = prepare_for_clipboard(text);
    let bytes = prepared.len();
    if !remote && native(prepared.clone()) {
        return Ok(CopyOutcome {
            native: true,
            bytes,
            truncated,
        });
    }
    let (terminal_text, terminal_truncated) = prepare_with_limit(&prepared, MAX_OSC52_BYTES);
    output.write_all(osc52(&terminal_text).as_bytes())?;
    output.flush()?;
    Ok(CopyOutcome {
        native: false,
        bytes: terminal_text.len(),
        truncated: truncated || terminal_truncated,
    })
}

pub fn prepare_for_clipboard(text: &str) -> (String, bool) {
    prepare_with_limit(text, MAX_CLIPBOARD_BYTES)
}

fn prepare_with_limit(text: &str, limit: usize) -> (String, bool) {
    let sanitized: String = text
        .chars()
        .filter(|ch| !ch.is_control() || *ch == '\n' || *ch == '\t')
        .collect();
    if sanitized.len() <= limit {
        return (sanitized, false);
    }
    let mut end = limit;
    while end > 0 && !sanitized.is_char_boundary(end) {
        end -= 1;
    }
    (sanitized[..end].to_string(), true)
}

pub fn osc52(text: &str) -> String {
    let (prepared, _truncated) = prepare_with_limit(text, MAX_OSC52_BYTES);
    format!("\x1b]52;c;{}\x07", base64(prepared.as_bytes()))
}

pub fn read_clipboard_image() -> Option<std::path::PathBuf> {
    let mut clipboard = arboard::Clipboard::new().ok()?;
    let image = clipboard.get_image().ok()?;
    if image.width == 0 || image.height == 0 {
        return None;
    }
    let scratch = crate::scratch_files::create_scratch("ellmgate-clip", "png")?;
    let path = scratch.path;
    let file = scratch.file;
    let mut encoder = png::Encoder::new(
        std::io::BufWriter::new(file),
        image.width as u32,
        image.height as u32,
    );
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().ok()?;
    writer.write_image_data(&image.bytes).ok()?;
    writer.finish().ok()?;
    Some(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_copy_preserves_long_text_and_does_not_emit_terminal_sequences() {
        let text = "é".repeat(5000);
        let mut output = Vec::new();
        let outcome = copy_with(
            &text,
            false,
            |prepared| {
                assert_eq!(prepared, text);
                true
            },
            &mut output,
        )
        .unwrap();
        assert_eq!(
            outcome,
            CopyOutcome {
                native: true,
                bytes: 10000,
                truncated: false
            }
        );
        assert!(output.is_empty());
    }

    #[test]
    fn native_failure_falls_back_and_reports_terminal_truncation() {
        let text = "界".repeat(5000);
        let mut output = Vec::new();
        let outcome = copy_with(&text, false, |_| false, &mut output).unwrap();
        assert_eq!(
            outcome,
            CopyOutcome {
                native: false,
                bytes: 4095,
                truncated: true
            }
        );
        assert_eq!(output, osc52(&text).as_bytes());
        assert!(outcome.message().contains("truncated"));
    }

    #[test]
    fn ssh_uses_the_terminal_clipboard_without_touching_the_remote_desktop() {
        let mut output = Vec::new();
        let outcome = copy_with(
            "hello",
            true,
            |_| panic!("remote desktop clipboard"),
            &mut output,
        )
        .unwrap();
        assert!(!outcome.native);
        assert_eq!(output, osc52("hello").as_bytes());
    }

    #[test]
    fn terminal_write_failure_is_reported() {
        let mut output = &mut [0u8; 0][..];
        assert!(copy_with("hello", false, |_| false, &mut output).is_err());
    }

    #[test]
    fn base64_matches_known_vectors() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn osc52_wraps_the_base64_payload() {
        let sequence = osc52("hi");
        assert!(sequence.starts_with("\x1b]52;c;"));
        assert!(sequence.ends_with('\x07'));
        assert!(sequence.contains("aGk="));
    }

    #[test]
    fn prepare_for_clipboard_strips_embedded_escape_and_bell_bytes() {
        let hostile = "visible decoy\x1b]52;c;ZXZpbA==\x07 trailing";
        let (prepared, truncated) = prepare_for_clipboard(hostile);
        assert!(!truncated);
        assert!(!prepared.contains('\x1b'));
        assert!(!prepared.contains('\x07'));
        assert!(prepared.contains("visible decoy"));
        assert!(prepared.contains("trailing"));
    }

    #[test]
    fn prepare_for_clipboard_strips_arbitrary_control_bytes_but_keeps_newlines_and_tabs() {
        let text = "line one\nline\ttwo\r\x01\x07\x1b[8mhidden\x1b[0mline three";
        let (prepared, _) = prepare_for_clipboard(text);
        assert!(
            !prepared
                .chars()
                .any(|ch| ch.is_control() && ch != '\n' && ch != '\t')
        );
        assert!(prepared.contains('\n'));
        assert!(prepared.contains('\t'));
    }

    #[test]
    fn osc52_never_emits_a_second_live_escape_sequence_from_hostile_input() {
        let hostile = "prefix\x1b]52;c;aGVsbG8=\x07suffix";
        let sequence = osc52(hostile);
        let inner = sequence
            .strip_prefix("\x1b]52;c;")
            .and_then(|rest| rest.strip_suffix('\x07'))
            .expect("well-formed OSC52 envelope");
        assert!(
            !inner.contains('\x1b'),
            "payload must not carry a live escape byte: {inner:?}"
        );
        assert!(
            !inner.contains('\x07'),
            "payload must not carry a live bell byte: {inner:?}"
        );
    }

    #[test]
    fn prepare_for_clipboard_leaves_short_clean_text_unchanged() {
        let (prepared, truncated) = prepare_for_clipboard("hello world");
        assert_eq!(prepared, "hello world");
        assert!(!truncated);
    }

    #[test]
    fn prepare_for_clipboard_truncates_at_the_byte_cap_on_a_char_boundary() {
        let text = "é".repeat(MAX_CLIPBOARD_BYTES);
        let (prepared, truncated) = prepare_for_clipboard(&text);
        assert!(truncated);
        assert!(prepared.len() <= MAX_CLIPBOARD_BYTES);
        assert!(prepared.chars().all(|ch| ch == 'é'));
    }

    #[test]
    fn prepare_for_clipboard_does_not_truncate_at_exactly_the_cap() {
        let text = "a".repeat(MAX_CLIPBOARD_BYTES);
        let (prepared, truncated) = prepare_for_clipboard(&text);
        assert!(!truncated);
        assert_eq!(prepared.len(), MAX_CLIPBOARD_BYTES);
    }
}
