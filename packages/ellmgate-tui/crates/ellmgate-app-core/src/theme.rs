use ratatui::style::{Color, Modifier, Style};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Theme {
    pub accent: Style,
    pub text: Style,
    pub role_user: Style,
    pub role_assistant: Style,
    pub reasoning: Style,
    pub tool: Style,
    pub tool_ok: Style,
    pub tool_err: Style,
    pub patch: Style,
    pub heading: Style,
    pub code: Style,
    pub code_keyword: Style,
    pub code_string: Style,
    pub code_number: Style,
    pub code_comment: Style,
    pub quote: Style,
    pub rule: Style,
    pub diff_add: Style,
    pub diff_del: Style,
    pub diff_meta: Style,
    pub dim: Style,
    pub border_focused: Style,
    pub border_idle: Style,
    pub conn_ok: Style,
    pub conn_warn: Style,
    pub conn_err: Style,
    pub surface: Color,
}

pub const THEME_NAMES: &[&str] = &["dusk", "aqua", "amber", "light", "contrast"];

impl Theme {
    pub fn named(name: &str) -> Option<Self> {
        match name {
            "dusk" => Some(Self::dusk()),
            "aqua" => Some(Self::aqua()),
            "amber" => Some(Self::amber()),
            "light" => Some(Self::light()),
            "contrast" => Some(Self::high_contrast()),
            _ => None,
        }
    }

    pub fn high_contrast() -> Self {
        let mut theme = Self::build(Color::Rgb(255, 255, 0), Color::Rgb(0, 255, 255));
        theme.text = Style::new().fg(Color::White).add_modifier(Modifier::BOLD);
        theme.dim = Style::new().fg(Color::Rgb(200, 200, 200));
        theme.tool = Style::new().fg(Color::Rgb(255, 255, 255));
        theme.reasoning = Style::new()
            .fg(Color::Rgb(220, 220, 220))
            .add_modifier(Modifier::ITALIC);
        theme.code = Style::new().fg(Color::Rgb(120, 255, 120));
        theme
    }

    pub fn is_light(&self) -> bool {
        *self == Self::light()
    }

    pub fn is_high_contrast(&self) -> bool {
        *self == Self::high_contrast()
    }

    pub fn light() -> Self {
        let mut theme = Self::build(Color::Rgb(0, 135, 95), Color::Rgb(0, 95, 175));
        theme.text = Style::new().fg(Color::Rgb(40, 44, 52));
        theme.tool = Style::new().fg(Color::Rgb(140, 110, 20));
        theme.code = Style::new().fg(Color::Rgb(20, 110, 80));
        theme.code_comment = Style::new()
            .fg(Color::Rgb(120, 128, 128))
            .add_modifier(Modifier::ITALIC);
        theme.conn_warn = Style::new().fg(Color::Rgb(150, 110, 10));
        theme.surface = Color::Rgb(238, 240, 243);
        theme
    }

    pub fn aqua() -> Self {
        Self::build(Color::Rgb(96, 205, 255), Color::Rgb(61, 245, 167))
    }

    pub fn amber() -> Self {
        Self::build(Color::Rgb(240, 190, 100), Color::Rgb(255, 150, 90))
    }

    pub fn dusk() -> Self {
        Self::build(Color::Rgb(61, 245, 167), Color::Rgb(96, 205, 255))
    }

    fn build(mint: Color, cyan: Color) -> Self {
        Self {
            accent: Style::new().fg(mint).add_modifier(Modifier::BOLD),
            text: Style::new().fg(Color::Rgb(198, 208, 216)),
            role_user: Style::new().fg(cyan).add_modifier(Modifier::BOLD),
            role_assistant: Style::new().fg(mint).add_modifier(Modifier::BOLD),
            reasoning: Style::new().add_modifier(Modifier::DIM | Modifier::ITALIC),
            tool: Style::new().fg(Color::Rgb(214, 191, 122)),
            tool_ok: Style::new().fg(mint),
            tool_err: Style::new()
                .fg(Color::Rgb(255, 107, 107))
                .add_modifier(Modifier::BOLD),
            patch: Style::new()
                .fg(Color::Rgb(197, 134, 232))
                .add_modifier(Modifier::DIM),
            heading: Style::new().fg(mint).add_modifier(Modifier::BOLD),
            code: Style::new().fg(Color::Rgb(150, 200, 175)),
            code_keyword: Style::new().fg(Color::Rgb(197, 134, 232)),
            code_string: Style::new().fg(Color::Rgb(158, 206, 106)),
            code_number: Style::new().fg(Color::Rgb(224, 175, 104)),
            code_comment: Style::new()
                .fg(Color::Rgb(110, 125, 120))
                .add_modifier(Modifier::ITALIC),
            quote: Style::new().add_modifier(Modifier::DIM | Modifier::ITALIC),
            rule: Style::new().add_modifier(Modifier::DIM),
            diff_add: Style::new().fg(mint),
            diff_del: Style::new().fg(Color::Rgb(255, 107, 107)),
            diff_meta: Style::new().fg(cyan).add_modifier(Modifier::DIM),
            dim: Style::new().add_modifier(Modifier::DIM),
            border_focused: Style::new().fg(mint),
            border_idle: Style::new().add_modifier(Modifier::DIM),
            conn_ok: Style::new().fg(mint).add_modifier(Modifier::BOLD),
            conn_warn: Style::new().fg(Color::Rgb(214, 191, 122)),
            conn_err: Style::new()
                .fg(Color::Rgb(255, 107, 107))
                .add_modifier(Modifier::BOLD),
            surface: Color::Rgb(8, 12, 20),
        }
    }

    pub fn border(&self, focused: bool) -> Style {
        if focused {
            self.border_focused
        } else {
            self.border_idle
        }
    }
}

impl Default for Theme {
    fn default() -> Self {
        Self::dusk()
    }
}
