use super::*;

#[test]
fn a_valid_hex_colour_becomes_an_rgb_colour() {
    assert_eq!(parse_hex_colour("#3DF5A7"), Some(Color::Rgb(61, 245, 167)));
    assert_eq!(parse_hex_colour("#000000"), Some(Color::Rgb(0, 0, 0)));
    assert_eq!(parse_hex_colour("#FFFFFF"), Some(Color::Rgb(255, 255, 255)));
}

#[test]
fn lowercase_and_mixed_case_hex_digits_are_accepted() {
    assert_eq!(parse_hex_colour("#3df5a7"), Some(Color::Rgb(61, 245, 167)));
    assert_eq!(parse_hex_colour("#aBcDeF"), Some(Color::Rgb(171, 205, 239)));
}

#[test]
fn a_colour_without_the_hash_is_rejected() {
    assert_eq!(parse_hex_colour("3DF5A7"), None);
    assert_eq!(parse_hex_colour("##3DF5A7"), None);
}

#[test]
fn a_colour_of_the_wrong_length_is_rejected() {
    for value in ["", "#", "#FFF", "#FFFFF", "#FFFFFFF", "#FFFFFFFF"] {
        assert_eq!(parse_hex_colour(value), None, "{value:?}");
    }
}

#[test]
fn a_colour_with_non_hex_characters_is_rejected() {
    for value in [
        "#GGGGGG",
        "#12345Z",
        "#+12345",
        "# 12345",
        "#12 456",
        " #123456",
        "#123456 ",
        "red",
        "#é1234",
        "#\u{0}12345",
    ] {
        assert_eq!(parse_hex_colour(value), None, "{value:?}");
    }
}

#[test]
fn no_color_counts_only_when_set_to_a_non_empty_value() {
    assert!(!no_color_requested(None));
    assert!(!no_color_requested(Some("")));
    assert!(no_color_requested(Some("1")));
    assert!(no_color_requested(Some("0")));
}

#[test]
fn persona_accents_show_in_the_normal_themes() {
    for name in ["dusk", "aqua", "amber", "light"] {
        let Some(theme) = Theme::named(name) else {
            panic!("{name} is a theme");
        };
        assert_eq!(
            persona_accent(Some("#FF8800"), &theme, false),
            Some(Color::Rgb(255, 136, 0)),
            "{name}"
        );
    }
}

#[test]
fn the_high_contrast_theme_drops_persona_accents() {
    assert_eq!(
        persona_accent(Some("#FF8800"), &Theme::high_contrast(), false),
        None
    );
}

#[test]
fn no_color_drops_persona_accents() {
    assert_eq!(persona_accent(Some("#FF8800"), &Theme::dusk(), true), None);
}

#[test]
fn a_missing_or_invalid_persona_colour_gives_no_accent() {
    assert_eq!(persona_accent(None, &Theme::dusk(), false), None);
    assert_eq!(persona_accent(Some("orange"), &Theme::dusk(), false), None);
}
