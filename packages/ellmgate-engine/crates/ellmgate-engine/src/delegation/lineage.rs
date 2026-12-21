use super::*;

pub(crate) struct Ancestor {
    pub id: String,
    pub record: Value,
    pub agents: Vec<String>,
}

pub(crate) struct Lineage {
    pub ancestors: Vec<Ancestor>,
    pub complete: bool,
    pub intact: bool,
}

impl Lineage {
    fn ended(ancestors: Vec<Ancestor>, complete: bool, intact: bool) -> Self {
        Self {
            ancestors,
            complete: complete && intact,
            intact,
        }
    }
}

pub(super) fn position_matches(record: &Value, ancestors: &[Ancestor]) -> bool {
    if !seal::claims_parent(record) {
        return true;
    }
    let Some(delegation) = record.get(RECORD_FIELD) else {
        return false;
    };
    let root = ancestors.last().map(|ancestor| ancestor.id.as_str());
    delegation.get("root").and_then(Value::as_str) == root
        && delegation.get("depth").and_then(Value::as_u64) == u64::try_from(ancestors.len()).ok()
}

pub(super) fn parent_id(record: &Value, own: &str) -> Option<String> {
    record
        .get("parentId")
        .and_then(Value::as_str)
        .filter(|parent| !parent.is_empty() && *parent != own)
        .map(str::to_string)
}

pub(super) fn delegating_agents(record: &Value) -> Vec<String> {
    let Some(delegation) = record.get(RECORD_FIELD) else {
        return Vec::new();
    };
    let listed: Vec<String> = delegation
        .get(PARENT_AGENTS_FIELD)
        .and_then(Value::as_array)
        .map(|names| {
            names
                .iter()
                .filter_map(Value::as_str)
                .filter(|name| !name.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    if !listed.is_empty() {
        return listed;
    }
    delegation
        .get(PARENT_AGENT_FIELD)
        .and_then(Value::as_str)
        .filter(|name| !name.is_empty())
        .map(|name| vec![name.to_string()])
        .unwrap_or_default()
}

pub(crate) fn stored_root(record: &Value, own: &str) -> Option<String> {
    record
        .get(RECORD_FIELD)?
        .get("root")?
        .as_str()
        .filter(|root| !root.is_empty() && *root != own)
        .map(str::to_string)
}

pub(crate) struct Position<'a> {
    pub root: &'a str,
    pub depth: usize,
}

pub(crate) fn delegation_record(
    agent: &str,
    previous: Option<&Value>,
    position: Option<Position<'_>>,
) -> Value {
    let mut agents = previous.map(delegating_agents).unwrap_or_default();
    if !agents.iter().any(|known| known == agent) {
        agents.push(agent.to_string());
    }
    let earlier = previous.and_then(|record| record.get(RECORD_FIELD));
    let root = position.as_ref().map_or_else(
        || {
            earlier
                .and_then(|found| found.get("root"))
                .cloned()
                .unwrap_or(Value::Null)
        },
        |found| Value::String(found.root.to_string()),
    );
    let depth = position.as_ref().map_or_else(
        || {
            earlier
                .and_then(|found| found.get("depth"))
                .cloned()
                .unwrap_or(Value::Null)
        },
        |found| json!(found.depth),
    );
    let generation = earlier
        .and_then(|found| found.get(GENERATION_FIELD))
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .saturating_add(1);
    json!({
        (PARENT_AGENT_FIELD): agent,
        (PARENT_AGENTS_FIELD): agents,
        "root": root,
        "depth": depth,
        (DELEGATED_FIELD): true,
        (GENERATION_FIELD): generation,
    })
}

pub(crate) fn lineage_from(
    session_id: &str,
    record: Option<&Value>,
    read: &dyn Fn(&str) -> Option<Value>,
    intact: &dyn Fn(&Value) -> bool,
) -> Lineage {
    let mut seen = HashSet::from([session_id.to_string()]);
    let mut ancestors = Vec::new();
    let mut child_id = session_id.to_string();
    let Some(own) = record else {
        return Lineage::ended(ancestors, true, true);
    };
    if !intact(own) {
        return Lineage::ended(ancestors, false, false);
    }
    let mut child = own.clone();
    loop {
        let Some(id) = parent_id(&child, &child_id) else {
            let positioned = position_matches(own, &ancestors);
            return Lineage::ended(ancestors, true, positioned);
        };
        let parent = read(&id);
        let Some(parent) = parent.filter(|_| seen.insert(id.clone())) else {
            return Lineage::ended(ancestors, false, true);
        };
        if !intact(&parent) {
            return Lineage::ended(ancestors, false, false);
        }
        if ancestors.len() >= MAX_ANCESTORS {
            return Lineage::ended(ancestors, false, true);
        }
        ancestors.push(Ancestor {
            id: id.clone(),
            record: parent.clone(),
            agents: delegating_agents(&child),
        });
        child_id = id;
        child = parent;
    }
}

pub(crate) struct Governed {
    pub lineage: Lineage,
    pub record: Option<Value>,
}

pub(crate) fn lineage_checked(state: &AppState, directory: &str, session_id: &str) -> Governed {
    let floors = std::cell::RefCell::new(HashMap::from([(
        session_id.to_string(),
        freshness_floor(session_id),
    )]));
    let record = match crate::session::session_record_checked(state, directory, session_id) {
        crate::session::StoredRecord::Found(record) => Some(record),
        crate::session::StoredRecord::Absent if !running(session_id) => None,
        crate::session::StoredRecord::Absent | crate::session::StoredRecord::Unreadable => {
            return Governed {
                lineage: Lineage::ended(Vec::new(), false, false),
                record: None,
            };
        }
    };
    let lineage = lineage_from(
        session_id,
        record.as_ref(),
        &|id| {
            floors
                .borrow_mut()
                .entry(id.to_string())
                .or_insert_with(|| freshness_floor(id));
            crate::session::session_record(state, directory, id)
        },
        &|found| {
            let floor = found
                .get("id")
                .and_then(Value::as_str)
                .and_then(|id| floors.borrow().get(id).copied())
                .unwrap_or(0);
            sealed_since(state, found, floor)
        },
    );
    Governed { lineage, record }
}

#[cfg(test)]
pub(crate) fn lineage(state: &AppState, directory: &str, session_id: &str) -> Lineage {
    lineage_checked(state, directory, session_id).lineage
}

pub(crate) fn depth_of(found: &Lineage) -> usize {
    if found.complete {
        found.ancestors.len()
    } else {
        MAX_SUBAGENT_DEPTH
    }
}

#[cfg(test)]
pub(crate) fn depth(state: &AppState, directory: &str, session_id: &str) -> usize {
    depth_of(&lineage(state, directory, session_id))
}

pub(crate) fn root_in(found: &Lineage, session_id: &str) -> String {
    found
        .ancestors
        .last()
        .filter(|_| found.intact)
        .map(|ancestor| ancestor.id.clone())
        .unwrap_or_else(|| session_id.to_string())
}
