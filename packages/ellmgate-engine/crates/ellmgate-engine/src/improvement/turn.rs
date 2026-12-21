use serde_json::{Value, json};

use crate::AppState;

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct RootTurn {
    pub session_id: String,
    pub user_message_id: String,
    pub agent: String,
    pub model: (String, String),
    pub task: String,
}

fn text_of(message: &Value) -> String {
    message
        .get("parts")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|part| part.get("type").and_then(Value::as_str) == Some("text"))
        .filter(|part| part.get("synthetic").and_then(Value::as_bool) != Some(true))
        .filter_map(|part| part.get("text").and_then(Value::as_str))
        .collect::<Vec<&str>>()
        .join("\n")
}

fn model_of(info: &Value) -> (String, String) {
    let field = |key: &str| {
        info.get("model")
            .and_then(|model| model.get(key))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    };
    (field("providerId"), field("modelId"))
}

pub(crate) fn root_turn(
    state: &AppState,
    directory: &str,
    session_id: &str,
    agent: &str,
) -> Option<RootTurn> {
    let messages = crate::session::assemble_messages(state, directory, session_id);
    let last_user = messages.iter().rev().find(|message| {
        message
            .get("info")
            .and_then(|info| info.get("role"))
            .and_then(Value::as_str)
            == Some("user")
    })?;
    let info = last_user.get("info")?;
    let mut model = model_of(info);
    if model.1.is_empty() {
        model = crate::session::last_model(state, directory, session_id);
    }
    Some(RootTurn {
        session_id: session_id.to_string(),
        user_message_id: info.get("id")?.as_str()?.to_string(),
        agent: agent.to_string(),
        model,
        task: text_of(last_user),
    })
}

pub(crate) struct Answer {
    pub assistant: Value,
}

impl Answer {
    pub(crate) fn open(
        state: &AppState,
        directory: &str,
        turn: &RootTurn,
        place: (&str, &str),
    ) -> Self {
        let assistant = json!({
            "id": crate::id_mint::mint_string(crate::id_mint::EidKind::Message),
            "parentId": turn.user_message_id,
            "role": "assistant",
            "mode": turn.agent,
            "agent": turn.agent,
            "path": { "cwd": place.1, "root": place.0 },
            "cost": 0,
            "tokens": { "input": 0, "output": 0, "reasoning": 0, "cache": { "read": 0, "write": 0 } },
            "modelId": turn.model.1,
            "providerId": turn.model.0,
            "time": { "created": crate::clock::now_ms() },
            "sessionId": turn.session_id,
        });
        crate::session::update_message(state, directory, &assistant);
        crate::session::set_status(directory, &turn.session_id, "busy");
        Self { assistant }
    }

    pub(crate) fn id(&self) -> String {
        self.assistant
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    }

    fn session_id(&self) -> String {
        self.assistant
            .get("sessionId")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    }

    pub(crate) fn say(&self, state: &AppState, directory: &str, text: &str) {
        crate::session::update_part(
            state,
            directory,
            &json!({
                "id": crate::id_mint::mint_string(crate::id_mint::EidKind::Block),
                "messageId": self.id(),
                "sessionId": self.session_id(),
                "type": "text",
                "text": text,
            }),
            None,
        );
    }

    pub(crate) fn finish(self, state: &AppState, directory: &str, finish: &str) -> Value {
        let mut assistant = self.assistant;
        if let Value::Object(map) = &mut assistant {
            let created = map
                .get("time")
                .and_then(|time| time.get("created"))
                .cloned()
                .unwrap_or(Value::Null);
            map.insert(String::from("finish"), json!(finish));
            map.insert(
                String::from("time"),
                json!({ "created": created, "completed": crate::clock::now_ms() }),
            );
        }
        crate::session::update_message(state, directory, &assistant);
        let session_id = assistant
            .get("sessionId")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let id = assistant
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        crate::session::set_idle(state, directory, &session_id);
        let parts = crate::session::message_parts(state, directory, &id);
        json!({ "info": assistant, "parts": parts })
    }
}

pub(crate) fn refused(
    state: &AppState,
    directory: &str,
    turn: &RootTurn,
    place: (&str, &str),
    text: &str,
) -> Value {
    crate::lessons::turn_context::take(&turn.session_id);
    let answer = Answer::open(state, directory, turn, place);
    answer.say(state, directory, text);
    answer.finish(state, directory, "stop")
}
