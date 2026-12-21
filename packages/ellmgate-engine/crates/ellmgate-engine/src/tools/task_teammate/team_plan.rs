use std::collections::HashSet;

use serde_json::Value;

use super::scope;

pub(crate) struct TeammateTask {
    pub(crate) id: String,
    pub(crate) description: String,
    pub(crate) prompt: String,
    pub(crate) subagent_type: String,
    pub(crate) depends_on: Vec<String>,
    pub(crate) scope: Vec<String>,
}

fn text_field(entry: &Value, field: &str) -> String {
    entry
        .get(field)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn parse_entry(index: usize, entry: &Value) -> anyhow::Result<TeammateTask> {
    Ok(TeammateTask {
        id: entry
            .get("id")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| index.to_string()),
        description: text_field(entry, "description"),
        prompt: text_field(entry, "prompt"),
        subagent_type: text_field(entry, "subagent_type"),
        depends_on: entry
            .get("dependsOn")
            .and_then(Value::as_array)
            .map(|deps| {
                deps.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default(),
        scope: scope::requested(entry)?,
    })
}

pub(crate) fn parse_teammate_tasks(input: &Value) -> anyhow::Result<Vec<TeammateTask>> {
    let entries = input
        .get("tasks")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow::anyhow!("tasks is required"))?;
    if entries.len() < 2 {
        return Err(anyhow::anyhow!("teammate requires at least 2 tasks"));
    }
    entries
        .iter()
        .enumerate()
        .map(|(index, entry)| parse_entry(index, entry))
        .collect()
}

fn check_ids(tasks: &[TeammateTask]) -> Result<HashSet<String>, String> {
    let mut ids = HashSet::new();
    for task in tasks {
        if !ids.insert(task.id.clone()) {
            return Err(format!("Duplicate task id: \"{}\"", task.id));
        }
    }
    for task in tasks {
        for dep in &task.depends_on {
            if dep == &task.id {
                return Err(format!("Task \"{}\" cannot depend on itself", task.id));
            }
            if !ids.contains(dep) {
                return Err(format!(
                    "Task \"{}\" depends on unknown task \"{dep}\"",
                    task.id
                ));
            }
        }
    }
    Ok(ids)
}

pub(crate) fn plan_dependency_waves(tasks: &[TeammateTask]) -> Result<Vec<Vec<String>>, String> {
    check_ids(tasks)?;
    let mut remaining: Vec<(String, HashSet<String>)> = tasks
        .iter()
        .map(|task| (task.id.clone(), task.depends_on.iter().cloned().collect()))
        .collect();
    let mut done: HashSet<String> = HashSet::new();
    let mut waves: Vec<Vec<String>> = Vec::new();
    while !remaining.is_empty() {
        let ready: Vec<String> = remaining
            .iter()
            .filter(|(_, deps)| deps.iter().all(|dep| done.contains(dep)))
            .map(|(id, _)| id.clone())
            .collect();
        if ready.is_empty() {
            let left = remaining
                .iter()
                .map(|(id, _)| id.clone())
                .collect::<Vec<_>>()
                .join(", ");
            return Err(format!("Circular dependency detected among tasks: {left}"));
        }
        done.extend(ready.iter().cloned());
        remaining.retain(|(id, _)| !ready.contains(id));
        waves.push(ready);
    }
    Ok(waves)
}
