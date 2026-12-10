use super::{palette, parse_colour};

#[test]
fn the_default_theme_is_professional_and_names_ignore_case() {
    assert_eq!(palette(None).unwrap().name, "professional");
    assert_eq!(palette(Some("Modern")).unwrap().name, "modern");
}

#[test]
fn an_unknown_theme_lists_the_choices() {
    let error = palette(Some("neon")).unwrap_err().to_string();
    assert!(
        error.contains("professional, modern, minimal, warm"),
        "{error}"
    );
}

#[test]
fn colours_accept_hex_with_or_without_a_hash_and_a_few_names() {
    assert_eq!(parse_colour("#1F3864"), Some(0x1F3864));
    assert_eq!(parse_colour("c00000"), Some(0xC00000));
    assert_eq!(parse_colour("Grey"), Some(0x7F7F7F));
    assert_eq!(parse_colour("#12345"), None);
    assert_eq!(parse_colour("teal-ish"), None);
}
