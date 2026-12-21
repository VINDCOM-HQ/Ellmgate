use serde::{Deserialize, Serialize};
use std::io::{self, Write};

pub const MAX_COMMAND: usize = 24 * 1024;
pub const MAX_RESPONSE: usize = 10 * 1024 * 1024;
pub const MAX_EDGE: u32 = 1920;
pub const MAX_PIXELS: u32 = 1600 * 900;
pub const VERSION: u8 = 1;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Viewport {
    pub width: u32,
    pub height: u32,
}

impl Viewport {
    pub fn valid(self) -> bool {
        (1..=MAX_EDGE).contains(&self.width)
            && (1..=MAX_EDGE).contains(&self.height)
            && self.width * self.height <= MAX_PIXELS
    }

    pub fn hidden(self) -> bool {
        self.width == 0 && self.height == 0
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Input {
    Move {
        x: i32,
        y: i32,
        modifiers: u32,
    },
    Leave,
    Button {
        x: i32,
        y: i32,
        button: u8,
        down: bool,
        clicks: u8,
        modifiers: u32,
    },
    Wheel {
        x: i32,
        y: i32,
        dx: i32,
        dy: i32,
        modifiers: u32,
    },
    Focus {
        focused: bool,
    },
    Key {
        code: u16,
        down: bool,
        modifiers: u32,
    },
    Text {
        text: String,
    },
}

impl Input {
    pub fn valid(&self) -> bool {
        match self {
            Self::Move { modifiers, .. } => *modifiers <= 255,
            Self::Button {
                button,
                clicks,
                modifiers,
                ..
            } => *button <= 2 && (1..=3).contains(clicks) && *modifiers <= 255,
            Self::Wheel {
                dx, dy, modifiers, ..
            } => dx.unsigned_abs() <= 2400 && dy.unsigned_abs() <= 2400 && *modifiers <= 255,
            Self::Key {
                code, modifiers, ..
            } => (1..=254).contains(code) && *modifiers <= 255,
            Self::Text { text } => !text.is_empty() && text.len() <= 4096 && !text.contains('\0'),
            Self::Focus { .. } | Self::Leave => true,
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Open {
    pub version: u8,
    pub address: String,
    pub protected: Vec<String>,
    pub proxy_port: u16,
    pub viewport: Viewport,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    Resize { viewport: Viewport },
    Frame { since: u64 },
    Input { input: Input },
    Capture,
    Inspect,
    DevTools,
    Close,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Response {
    Ready { version: u8 },
    Ok,
    Frame { sequence: u64, png: String },
    Unchanged,
    Unavailable,
    Details { details: serde_json::Value },
}

pub fn write_message<T: Serialize>(
    writer: &mut impl Write,
    value: &T,
    limit: usize,
) -> io::Result<()> {
    let bytes = serde_json::to_vec(value).map_err(io::Error::other)?;
    if bytes.len() > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Oversized Chromium message",
        ));
    }
    writer.write_all(&bytes)?;
    writer.write_all(b"\n")?;
    writer.flush()
}
