use super::*;

pub(super) fn leased(session_id: &str) -> bool {
    locked(&LEASES)
        .get(session_id)
        .is_some_and(|count| *count > 0)
}

pub(crate) fn forget_idle(session_id: &str) {
    if !running(session_id) {
        scopes().remove(session_id);
    }
}

pub(crate) fn running(session_id: &str) -> bool {
    leased(session_id) || slots::is_admitted(session_id)
}

pub(super) fn read_only_ceiling() -> &'static [Vec<Value>] {
    READ_ONLY_CEILING.get_or_init(|| vec![delegated(read_only_rules())])
}

pub(super) fn scopes() -> std::sync::MutexGuard<'static, HashMap<String, Scope>> {
    SCOPES
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

pub(crate) fn register(session_id: &str, scope: Scope) {
    scopes().insert(session_id.to_string(), scope);
}

pub(crate) fn forget(session_id: &str) {
    let mut removed = if running(session_id) {
        Vec::new()
    } else {
        vec![session_id.to_string()]
    };
    scopes().retain(|id, scope| {
        let doomed = id == session_id || scope.root.as_deref() == Some(session_id);
        let kept = running(id);
        if doomed && !kept {
            removed.push(id.clone());
        }
        !doomed || kept
    });
    let mut freshest = locked(&FRESHEST);
    for id in &removed {
        freshest.remove(id);
    }
    drop(freshest);
    locked(&TREES).remove(session_id);
}

pub(super) fn end_tree_if_idle(scopes: &HashMap<String, Scope>, session_id: &str) {
    let root = scopes
        .get(session_id)
        .and_then(|scope| scope.root.clone())
        .unwrap_or_else(|| session_id.to_string());
    let busy = scopes.iter().any(|(id, scope)| {
        id != session_id && (id == &root || scope.root.as_deref() == Some(root.as_str()))
    });
    if !busy {
        locked(&TREES).remove(&root);
    }
}

pub(crate) struct ScopeLease {
    session_id: String,
}

impl ScopeLease {
    pub(crate) fn new(session_id: &str) -> Self {
        *locked(&LEASES).entry(session_id.to_string()).or_insert(0) += 1;
        Self {
            session_id: session_id.to_string(),
        }
    }
}

impl Drop for ScopeLease {
    fn drop(&mut self) {
        let mut scopes = scopes();
        let mut leases = locked(&LEASES);
        let remaining = leases.get_mut(&self.session_id).map_or(0, |count| {
            *count = count.saturating_sub(1);
            *count
        });
        if remaining == 0 {
            leases.remove(&self.session_id);
            if !slots::is_admitted(&self.session_id) {
                end_tree_if_idle(&scopes, &self.session_id);
                scopes.remove(&self.session_id);
            }
        }
    }
}

pub(crate) fn approval_session(session_id: &str) -> String {
    scopes()
        .get(session_id)
        .and_then(|found| found.root.clone())
        .unwrap_or_else(|| session_id.to_string())
}

pub(crate) fn ceilings(session_id: &str) -> Arc<[Vec<Value>]> {
    if let Some(found) = scopes().get(session_id) {
        return found.ceilings.clone();
    }
    if running(session_id) {
        return Arc::from(read_only_ceiling());
    }
    Arc::from(Vec::new())
}

pub(crate) fn with_ceilings<T>(session_id: &str, read: impl FnOnce(&[Vec<Value>]) -> T) -> T {
    read(&ceilings(session_id))
}

pub(crate) fn is_read_only(session_id: &str) -> bool {
    with_ceilings(session_id, |layers| {
        layers.iter().flatten().any(|rule| {
            rule.get("permission").and_then(Value::as_str) == Some(READ_ONLY_SHELL_PERMISSION)
        })
    })
}

pub(crate) struct Label {
    pub root_session_id: String,
    pub agent: String,
}

pub(crate) fn label(session_id: &str) -> Option<Label> {
    let guard = scopes();
    let found = guard.get(session_id)?;
    let root_session_id = found
        .root
        .as_deref()
        .filter(|root| *root != session_id)?
        .to_string();
    Some(Label {
        root_session_id,
        agent: found.agent.clone(),
    })
}

pub(crate) fn labelled(session_id: &str, mut info: Value) -> Value {
    if let (Some(found), Some(fields)) = (label(session_id), info.as_object_mut()) {
        fields.insert(
            String::from("rootSessionId"),
            Value::String(found.root_session_id),
        );
        fields.insert(String::from("agent"), Value::String(found.agent));
    }
    if let (Some(probe), Some(fields)) = (
        crate::improvement::registry::label(session_id),
        info.as_object_mut(),
    ) {
        fields.insert(String::from("probe"), probe);
    }
    info
}
