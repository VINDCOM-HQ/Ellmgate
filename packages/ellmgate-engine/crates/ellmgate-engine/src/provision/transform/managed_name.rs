use serde_json::Value;

const MAX_NAME_LENGTH: usize = 128;
const RESERVED_DEVICE_NAMES: [&str; 4] = ["CON", "PRN", "AUX", "NUL"];
const NUMBERED_DEVICE_PREFIXES: [&str; 2] = ["COM", "LPT"];

fn is_allowed_character(character: char) -> bool {
    character.is_ascii_alphanumeric() || character == '-' || character == '_'
}

fn is_reserved_device_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    if RESERVED_DEVICE_NAMES.contains(&upper.as_str()) {
        return true;
    }
    NUMBERED_DEVICE_PREFIXES.iter().any(|prefix| {
        upper
            .strip_prefix(prefix)
            .is_some_and(|rest| rest.len() == 1 && rest.chars().all(|digit| digit.is_ascii_digit()))
    })
}

pub(crate) fn validate_skill_name(name: &str) -> Result<(), String> {
    let valid = !name.is_empty()
        && name.len() <= MAX_NAME_LENGTH
        && name.chars().all(is_allowed_character)
        && !is_reserved_device_name(name);
    if valid {
        Ok(())
    } else {
        Err(format!(
            "Refusing managed skill name {name:?}: a skill name must be 1-{MAX_NAME_LENGTH} letters, digits, '-' or '_' and not a reserved device name."
        ))
    }
}

pub(crate) fn managed_skill_name(skill: &Value) -> Result<&str, String> {
    let name = skill
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| String::from("Refusing a managed skill without a skill name."))?;
    validate_skill_name(name)?;
    Ok(name)
}

pub(crate) fn managed_skills(config_section: &Value) -> Result<Vec<Value>, String> {
    let skills = super::as_slice(config_section, "managedSkills");
    let mut seen = std::collections::HashSet::new();
    for skill in skills {
        let name = managed_skill_name(skill)?;
        if !seen.insert(name.to_ascii_lowercase()) {
            return Err(format!(
                "Refusing managed skill name {name:?}: it is a duplicate of another skill name, ignoring case."
            ));
        }
    }
    Ok(skills.to_vec())
}

#[cfg(test)]
#[path = "managed_name_tests.rs"]
mod tests;
