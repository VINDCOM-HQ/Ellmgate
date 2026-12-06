use tokio::sync::mpsc;

const OUTPUT_CAP: usize = 64_000;

pub struct ShellState {
    pub pty_id: String,
    pub output: String,
    sender: mpsc::UnboundedSender<String>,
}

impl ShellState {
    pub fn new(pty_id: String, sender: mpsc::UnboundedSender<String>) -> Self {
        Self {
            pty_id,
            output: String::new(),
            sender,
        }
    }

    pub fn send(&self, data: &str) {
        let _ = self.sender.send(data.to_string());
    }

    pub fn push_output(&mut self, data: &str) {
        self.output.push_str(&strip_ansi(data));
        if self.output.len() > OUTPUT_CAP {
            let cut = self.output.len() - OUTPUT_CAP;
            let boundary = (cut..self.output.len())
                .find(|&index| self.output.is_char_boundary(index))
                .unwrap_or(self.output.len());
            self.output = self.output[boundary..].to_string();
        }
    }
}

pub fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '\x1b' => match chars.peek() {
                Some('[') => {
                    chars.next();
                    for next in chars.by_ref() {
                        if ('\x40'..='\x7e').contains(&next) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    while let Some(next) = chars.next() {
                        if next == '\x07' {
                            break;
                        }
                        if next == '\x1b' {
                            chars.next();
                            break;
                        }
                    }
                }
                Some(_) => {
                    chars.next();
                }
                None => {}
            },
            '\r' | '\x07' => {}
            other => out.push(other),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_csi_color_codes_and_carriage_returns() {
        let raw = "\x1b[32mhello\x1b[0m\r\nworld\r\n";
        assert_eq!(strip_ansi(raw), "hello\nworld\n");
    }

    #[test]
    fn strips_osc_title_sequences() {
        let raw = "\x1b]0;my title\x07done";
        assert_eq!(strip_ansi(raw), "done");
    }

    #[test]
    fn push_output_caps_the_buffer_length() {
        let (tx, _rx) = mpsc::unbounded_channel();
        let mut shell = ShellState::new("pty_1".into(), tx);
        for _ in 0..5000 {
            shell.push_output("0123456789abcdef");
        }
        assert!(shell.output.len() <= OUTPUT_CAP + 16);
    }
}
