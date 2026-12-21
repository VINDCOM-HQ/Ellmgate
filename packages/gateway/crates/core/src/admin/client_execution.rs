use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;

#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<Rule>")]
pub struct ClientExecutionRules(Vec<Rule>);

impl std::fmt::Debug for ClientExecutionRules {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_tuple("ClientExecutionRules")
            .field(&self.0.len())
            .finish()
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Operation {
    Command,
    Script,
    Program,
    Action,
}

#[derive(Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Rule {
    tool: String,
    path: String,
    operation: Operation,
    value: String,
}

fn identifier(text: &str) -> bool {
    (1..=64).contains(&text.len())
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

fn token(text: &str) -> bool {
    (1..=64).contains(&text.len())
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b'+'))
}

impl TryFrom<Vec<Rule>> for ClientExecutionRules {
    type Error = &'static str;
    fn try_from(rules: Vec<Rule>) -> Result<Self, Self::Error> {
        let mut seen = HashSet::new();
        if rules.len() > 32
            || !rules.iter().all(|rule| {
                identifier(&rule.tool)
                    && rule.path.len() <= 128
                    && rule.path.split('.').count() <= 6
                    && rule.path.split('.').all(identifier)
                    && match rule.operation {
                        Operation::Command | Operation::Script => rule.value.is_empty(),
                        Operation::Program | Operation::Action => token(&rule.value),
                    }
                    && seen.insert(rule)
            })
        {
            return Err("invalid client execution rules");
        }
        Ok(Self(rules))
    }
}

impl ClientExecutionRules {
    #[must_use]
    pub fn blocks(&self, name: &str, arguments: &str) -> bool {
        let mut matching = self.0.iter().filter(|rule| rule.tool == name).peekable();
        if matching.peek().is_none() {
            return false;
        }
        let Ok(args) = serde_json::from_str::<Value>(arguments) else {
            return true;
        };
        matching.any(|rule| rule.matches(&args))
    }
}

impl Rule {
    fn matches(&self, mut arg: &Value) -> bool {
        for field in self.path.split('.') {
            let Some(object) = arg.as_object() else {
                return true;
            };
            let Some(next) = object.get(field) else {
                return false;
            };
            arg = next;
        }
        match self.operation {
            Operation::Command | Operation::Script => true,
            Operation::Action => arg.as_str().is_none_or(|value| value == self.value),
            Operation::Program => {
                let program = match arg {
                    Value::Array(values) if values.iter().all(Value::is_string) => {
                        values.first().and_then(Value::as_str)
                    }
                    _ => arg.as_str(),
                };
                let Some(name) = program.and_then(|p| p.rsplit(['/', '\\']).next()) else {
                    return true;
                };
                name.is_empty() || name.contains('\0') || name == self.value
            }
        }
    }
}
