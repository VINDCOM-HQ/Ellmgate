use ratatui::style::Color;

use crate::theme::Theme;

const HEX_DIGITS: usize = 6;

pub fn parse_hex_colour(value: &str) -> Option<Color> {
    let digits = value.strip_prefix('#')?;
    if digits.len() != HEX_DIGITS || !digits.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let channel = |start: usize| u8::from_str_radix(digits.get(start..start + 2)?, 16).ok();
    Some(Color::Rgb(channel(0)?, channel(2)?, channel(4)?))
}

pub fn no_color_requested(value: Option<&str>) -> bool {
    value.is_some_and(|value| !value.is_empty())
}

pub fn persona_accent(hex: Option<&str>, theme: &Theme, no_color: bool) -> Option<Color> {
    if no_color || theme.is_high_contrast() {
        return None;
    }
    hex.and_then(parse_hex_colour)
}

#[cfg(test)]
#[path = "persona_colour_tests.rs"]
mod tests;
