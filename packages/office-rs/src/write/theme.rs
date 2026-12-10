use crate::error::Result;
use crate::write::invalid;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Palette {
    pub name: &'static str,
    pub primary: u32,
    pub accent: u32,
    pub light: u32,
    pub text: u32,
    pub muted: u32,
    pub series: [u32; 6],
    pub heading_font: &'static str,
    pub body_font: &'static str,
}

const PROFESSIONAL: Palette = Palette {
    name: "professional",
    primary: 0x1F3864,
    accent: 0x2E75B6,
    light: 0xD9E2F3,
    text: 0x262626,
    muted: 0x7F7F7F,
    series: [0x2E75B6, 0xED7D31, 0x70AD47, 0xFFC000, 0x5B9BD5, 0xA5A5A5],
    heading_font: "Calibri Light",
    body_font: "Calibri",
};

const MODERN: Palette = Palette {
    name: "modern",
    primary: 0x0F766E,
    accent: 0x14B8A6,
    light: 0xCCFBF1,
    text: 0x1F2937,
    muted: 0x6B7280,
    series: [0x0F766E, 0xF59E0B, 0x6366F1, 0xEF4444, 0x22C55E, 0x64748B],
    heading_font: "Arial",
    body_font: "Arial",
};

const MINIMAL: Palette = Palette {
    name: "minimal",
    primary: 0x334155,
    accent: 0x64748B,
    light: 0xF1F5F9,
    text: 0x0F172A,
    muted: 0x94A3B8,
    series: [0x334155, 0x94A3B8, 0x0EA5E9, 0xF97316, 0x10B981, 0xA855F7],
    heading_font: "Calibri",
    body_font: "Calibri",
};

const WARM: Palette = Palette {
    name: "warm",
    primary: 0x9A3412,
    accent: 0xEA580C,
    light: 0xFFEDD5,
    text: 0x292524,
    muted: 0x78716C,
    series: [0xEA580C, 0x9A3412, 0xCA8A04, 0x0D9488, 0x7C3AED, 0x57534E],
    heading_font: "Georgia",
    body_font: "Calibri",
};

pub const THEMES: [Palette; 4] = [PROFESSIONAL, MODERN, MINIMAL, WARM];

pub fn palette(name: Option<&str>) -> Result<Palette> {
    let Some(wanted) = name.map(str::trim).filter(|name| !name.is_empty()) else {
        return Ok(PROFESSIONAL);
    };
    THEMES
        .iter()
        .find(|theme| theme.name.eq_ignore_ascii_case(wanted))
        .copied()
        .ok_or_else(|| {
            let known: Vec<&str> = THEMES.iter().map(|theme| theme.name).collect();
            invalid(format!(
                "spec.theme: \"{wanted}\" is not a theme; use one of {}",
                known.join(", ")
            ))
        })
}

pub fn parse_colour(text: &str) -> Option<u32> {
    let trimmed = text.trim();
    let named = match trimmed.to_ascii_lowercase().as_str() {
        "black" => Some(0x000000),
        "white" => Some(0xFFFFFF),
        "red" => Some(0xC00000),
        "green" => Some(0x008000),
        "blue" => Some(0x0000FF),
        "yellow" => Some(0xFFF2CC),
        "orange" => Some(0xED7D31),
        "grey" | "gray" => Some(0x7F7F7F),
        _ => None,
    };
    if named.is_some() {
        return named;
    }
    let hex = trimmed.strip_prefix('#').unwrap_or(trimmed);
    if hex.len() == 6 && hex.chars().all(|ch| ch.is_ascii_hexdigit()) {
        return u32::from_str_radix(hex, 16).ok();
    }
    None
}

#[cfg(test)]
#[path = "theme_tests.rs"]
mod tests;
