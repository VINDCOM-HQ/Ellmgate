const WRAP_CHARS: usize = 400;
const MAX_ITEM_CHARS: usize = 64 * 1024;
pub(crate) const DEFAULT_MAX_LINES: usize = 20_000;

pub(crate) struct View {
    lines: Vec<String>,
    max_lines: usize,
    truncated: bool,
}

fn byte_at_char(text: &str, chars: usize) -> Option<usize> {
    text.char_indices().nth(chars).map(|(byte, _)| byte)
}

fn split_at_width(text: &str, width: usize) -> (&str, &str) {
    let Some(limit) = byte_at_char(text, width) else {
        return (text, "");
    };
    let cut = text[..limit]
        .char_indices()
        .enumerate()
        .filter(|(position, (_, ch))| *position > width / 2 && ch.is_whitespace())
        .map(|(_, (byte, _))| byte)
        .last()
        .unwrap_or(limit);
    (text[..cut].trim_end(), text[cut..].trim_start())
}

impl View {
    pub(crate) fn new(max_lines: Option<usize>) -> Self {
        Self {
            lines: Vec::new(),
            max_lines: max_lines.unwrap_or(DEFAULT_MAX_LINES),
            truncated: false,
        }
    }

    pub(crate) fn full(&self) -> bool {
        self.truncated
    }

    pub(crate) fn line(&mut self, text: impl Into<String>) {
        if self.lines.len() >= self.max_lines {
            self.truncated = true;
            return;
        }
        self.lines.push(text.into());
    }

    pub(crate) fn item(&mut self, locator: &str, text: &str) {
        if self.truncated {
            return;
        }
        let prefix = format!("{locator}  ");
        let indent = " ".repeat(prefix.chars().count());
        let width = WRAP_CHARS.saturating_sub(prefix.chars().count()).max(40);
        let cut_at = byte_at_char(text, MAX_ITEM_CHARS);
        let shown = cut_at.map_or(text, |byte| &text[..byte]);
        let (head, mut rest) = split_at_width(shown, width);
        self.line(format!("{prefix}{head}"));
        while !rest.is_empty() && !self.truncated {
            let (next, remaining) = split_at_width(rest, width);
            self.line(format!("{indent}{next}"));
            rest = remaining;
        }
        if cut_at.is_some() {
            self.line(format!(
                "{indent}[this item is longer than {MAX_ITEM_CHARS} characters; the rest is not shown]"
            ));
        }
    }

    pub(crate) fn finish(mut self, hint: &str) -> String {
        if self.truncated {
            self.lines.push(format!(
                "[view stopped after {} lines; {hint}]",
                self.max_lines
            ));
        }
        self.lines.join("\n")
    }
}

pub(crate) fn plural(count: usize, one: &str, many: &str) -> String {
    if count == 1 {
        format!("1 {one}")
    } else {
        format!("{count} {many}")
    }
}

#[cfg(test)]
#[path = "view_tests.rs"]
mod tests;
