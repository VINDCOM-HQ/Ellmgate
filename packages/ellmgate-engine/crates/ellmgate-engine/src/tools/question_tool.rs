use serde::Deserialize;
use serde_json::{Value, json};

use ellmgate_engine_api::tool_metadata::QuestionMetadata;

use crate::tools::ToolResult;

pub const NAME: &str = "question";
pub const DESCRIPTION: &str = include_str!("../../assets/tools/question.txt");
pub const SCHEMA: &str = r##"{"type":"object","properties":{"questions":{"type":"array","items":{"type":"object","properties":{"question":{"type":"string","description":"The full question text"},"header":{"type":"string","description":"Chip label, 30 characters at most"},"options":{"type":"array","items":{"type":"object","properties":{"label":{"type":"string","description":"Option text of one to five words"},"description":{"type":"string","description":"What picking this option means"}},"required":["label","description"],"additionalProperties":false},"description":"Options to offer"},"multiple":{"description":"Let the user pick more than one option","type":"boolean"}},"required":["question","header","options"],"additionalProperties":false},"description":"Questions for the user"}},"required":["questions"],"additionalProperties":false}"##;

const MAX_QUESTIONS: usize = 8;
const MAX_OPTIONS: usize = 12;
const MAX_HEADER_CHARS: usize = 30;

#[derive(Deserialize)]
struct QuestionInput {
    questions: Vec<QuestionItem>,
}

#[derive(Deserialize)]
struct QuestionItem {
    question: String,
    header: String,
    options: Vec<OptionItem>,
    #[serde(default)]
    multiple: bool,
}

#[derive(Deserialize)]
struct OptionItem {
    label: String,
    #[serde(default)]
    description: String,
}

pub fn is_question(name: &str) -> bool {
    name == NAME
}

pub fn definition() -> Value {
    json!({
        "type": "function",
        "function": {
            "name": NAME,
            "description": DESCRIPTION,
            "parameters": serde_json::from_str::<Value>(SCHEMA).unwrap_or_else(|_| json!({ "type": "object" })),
        }
    })
}

fn header_text(header: &str) -> String {
    header.trim().chars().take(MAX_HEADER_CHARS).collect()
}

fn valid_item(item: &QuestionItem) -> bool {
    !item.question.trim().is_empty()
        && item.options.len() <= MAX_OPTIONS
        && item
            .options
            .iter()
            .all(|option| !option.label.trim().is_empty())
}

pub(crate) fn engine_questions(input: &Value) -> anyhow::Result<Value> {
    let parsed: QuestionInput = serde_json::from_value(input.clone())
        .map_err(|_| anyhow::anyhow!("The question tool needs a questions list"))?;
    if parsed.questions.is_empty() || parsed.questions.len() > MAX_QUESTIONS {
        return Err(anyhow::anyhow!(
            "Ask between 1 and {MAX_QUESTIONS} questions at a time"
        ));
    }
    if !parsed.questions.iter().all(valid_item) {
        return Err(anyhow::anyhow!(
            "Every question needs text, and every option needs a label (at most {MAX_OPTIONS} options)"
        ));
    }
    let questions: Vec<Value> = parsed
        .questions
        .iter()
        .map(|item| {
            json!({
                "question": item.question.trim(),
                "header": header_text(&item.header),
                "multiple": item.multiple,
                "custom": true,
                "options": item
                    .options
                    .iter()
                    .map(|option| json!({ "label": option.label.trim(), "description": option.description.trim() }))
                    .collect::<Vec<Value>>(),
            })
        })
        .collect();
    Ok(Value::Array(questions))
}

fn answer_text(answer: &Value) -> String {
    let picked: Vec<&str> = answer
        .as_array()
        .map(|values| values.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    if picked.is_empty() {
        String::from("(no answer)")
    } else {
        picked.join(", ")
    }
}

fn answer_lists(answers: &Value) -> Vec<Vec<String>> {
    answers
        .as_array()
        .map(|replies| {
            replies
                .iter()
                .map(|reply| {
                    reply
                        .as_array()
                        .map(|picked| {
                            picked
                                .iter()
                                .filter_map(Value::as_str)
                                .map(str::to_string)
                                .collect()
                        })
                        .unwrap_or_default()
                })
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn answers_output(questions: &Value, answers: &Value) -> String {
    let asked = questions.as_array().cloned().unwrap_or_default();
    let replies = answers.as_array().cloned().unwrap_or_default();
    let lines: Vec<String> = asked
        .iter()
        .enumerate()
        .map(|(index, question)| {
            let text = question
                .get("question")
                .and_then(Value::as_str)
                .unwrap_or("");
            let reply = replies
                .get(index)
                .map(answer_text)
                .unwrap_or_else(|| String::from("(no answer)"));
            format!("\"{text}\" = \"{reply}\"")
        })
        .collect();
    format!(
        "The user answered: {}. Carry on with these answers in mind.",
        lines.join("; ")
    )
}

pub async fn execute(
    directory: &str,
    session_id: &str,
    message_id: &str,
    call_id: &str,
    input: &Value,
) -> anyhow::Result<ToolResult> {
    let questions = engine_questions(input)?;
    let tool = json!({ "messageId": message_id, "callId": call_id });
    let outcome = crate::question::ask(directory, session_id, questions.clone(), Some(tool)).await;
    match outcome {
        crate::question::Outcome::Answers(answers) => {
            let count = questions.as_array().map(Vec::len).unwrap_or(0);
            let title = if count == 1 {
                String::from("Asked 1 question")
            } else {
                format!("Asked {count} questions")
            };
            Ok(ToolResult {
                title,
                output: answers_output(&questions, &answers),
                metadata: Some(super::ToolMetadata::Question(QuestionMetadata {
                    answers: answer_lists(&answers),
                })),
            })
        }
        crate::question::Outcome::Rejected => Err(crate::tool_refusal::question_dismissed()),
    }
}

#[cfg(test)]
#[path = "question_tool_tests.rs"]
mod tests;
