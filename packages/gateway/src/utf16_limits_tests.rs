use super::utf16_len;

#[test]
fn length_counts_utf16_code_units_not_bytes_or_chars() {
    assert_eq!(utf16_len(""), 0);
    assert_eq!(utf16_len("abc"), 3);
    assert_eq!(utf16_len("é"), 1);
    assert_eq!(utf16_len("\u{1F600}"), 2);
    assert_eq!(utf16_len("a\u{1F600}é"), 4);
}
