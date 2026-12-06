use ellmgate_engine_api::block::MessageBlock;

use super::Transcript;
use crate::message_view::{Entry, ToolView};

fn metadata_line(entry: &Entry) -> Option<String> {
    let model = entry.model_id()?;
    let agent = entry
        .agent()
        .map(|agent| format!(" · {agent}"))
        .unwrap_or_default();
    Some(format!("_model: {model}{agent}_"))
}

fn block_markdown(
    block: &MessageBlock,
    include_tools: bool,
    include_reasoning: bool,
) -> Option<String> {
    match block {
        MessageBlock::Reasoning(reasoning)
            if include_reasoning && !reasoning.text.trim().is_empty() =>
        {
            Some(format!("> {}", reasoning.text.trim().replace('\n', "\n> ")))
        }
        MessageBlock::ToolCall(tool) if include_tools => Some(
            format!("`{}` {}", tool.tool_name, tool.title().unwrap_or_default())
                .trim()
                .to_string(),
        ),
        _ => None,
    }
}

impl Transcript {
    pub fn to_markdown(&self) -> String {
        self.to_markdown_with(true, true, false)
    }

    pub fn to_markdown_with(
        &self,
        include_tools: bool,
        include_reasoning: bool,
        include_metadata: bool,
    ) -> String {
        let mut out = format!("# Session {}\n", self.session_id);
        if include_metadata {
            out.push_str(&format!(
                "\n- Messages: {}\n- Total cost: ${:.4}\n- Output tokens: {}\n",
                self.messages.len(),
                self.total_cost(),
                self.total_output_tokens()
            ));
        }
        for entry in &self.messages {
            let mut sections: Vec<String> = Vec::new();
            if include_metadata
                && entry.is_assistant()
                && let Some(line) = metadata_line(entry)
            {
                sections.push(line);
            }
            let text = entry.text();
            if !text.is_empty() {
                sections.push(text);
            }
            sections.extend(
                entry
                    .blocks
                    .iter()
                    .filter_map(|block| block_markdown(block, include_tools, include_reasoning)),
            );
            if sections.is_empty() {
                continue;
            }
            out.push_str(&format!(
                "\n## {}\n\n{}\n",
                entry.role(),
                sections.join("\n\n")
            ));
        }
        out
    }
}
