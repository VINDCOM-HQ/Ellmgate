use ellmgate_engine_api::terminal::TerminalServerMessage;
use futures_util::stream::BoxStream;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::protocol::Message;

pub enum PtyOutput {
    Data(String),
    Exited(i64),
    Closed,
}

pub struct PtyConnection {
    pub input: mpsc::UnboundedSender<String>,
    pub output: BoxStream<'static, PtyOutput>,
}

#[derive(Default)]
pub(crate) struct Utf8Stream {
    carry: Vec<u8>,
}

impl Utf8Stream {
    pub(crate) fn push(&mut self, bytes: &[u8]) -> String {
        self.carry.extend_from_slice(bytes);
        let mut out = String::new();
        while !self.carry.is_empty() {
            match std::str::from_utf8(&self.carry) {
                Ok(text) => {
                    out.push_str(text);
                    self.carry.clear();
                }
                Err(error) => {
                    let valid = error.valid_up_to();
                    out.push_str(&String::from_utf8_lossy(&self.carry[..valid]));
                    match error.error_len() {
                        None => {
                            self.carry.drain(..valid);
                            break;
                        }
                        Some(len) => {
                            out.push('\u{FFFD}');
                            self.carry.drain(..valid + len);
                        }
                    }
                }
            }
        }
        out
    }
}

pub(crate) fn input_frame(input: String) -> Message {
    Message::Binary(input.into_bytes())
}

pub(crate) fn output_of(frame: Message, decoder: &mut Utf8Stream) -> Option<PtyOutput> {
    match frame {
        Message::Binary(bytes) => {
            let text = decoder.push(&bytes);
            (!text.is_empty()).then_some(PtyOutput::Data(text))
        }
        Message::Text(text) => match serde_json::from_str::<TerminalServerMessage>(&text) {
            Ok(TerminalServerMessage::Exited { exit_code }) => Some(PtyOutput::Exited(exit_code)),
            Err(_) => None,
        },
        Message::Close(_) => Some(PtyOutput::Closed),
        _ => None,
    }
}

#[cfg(test)]
#[path = "pty_tests.rs"]
mod tests;
