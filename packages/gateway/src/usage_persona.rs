use ellmgate_engine_config::harness::is_agent_name;

#[must_use]
pub(crate) fn reportable_persona_name(raw: Option<&str>) -> Option<&str> {
    raw.map(str::trim).filter(|name| is_agent_name(name))
}

#[cfg(test)]
#[path = "usage_persona_tests.rs"]
mod tests;
