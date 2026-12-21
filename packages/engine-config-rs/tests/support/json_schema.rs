use serde_json::Value;

pub fn errors(root: &Value, instance: &Value) -> Vec<String> {
    check(root, root, instance, "")
}

fn resolve<'a>(root: &'a Value, schema: &'a Value) -> &'a Value {
    match schema.get("$ref").and_then(Value::as_str) {
        Some(reference) => {
            let name = reference.trim_start_matches("#/$defs/");
            root.get("$defs")
                .and_then(|defs| defs.get(name))
                .unwrap_or_else(|| panic!("unresolved {reference}"))
        }
        None => schema,
    }
}

fn type_matches(expected: &str, instance: &Value) -> bool {
    match expected {
        "object" => instance.is_object(),
        "array" => instance.is_array(),
        "string" => instance.is_string(),
        "boolean" => instance.is_boolean(),
        "number" => instance.is_number(),
        "integer" => instance.as_i64().is_some() || instance.as_u64().is_some(),
        "null" => instance.is_null(),
        other => panic!("unsupported type {other}"),
    }
}

fn check(root: &Value, schema: &Value, instance: &Value, path: &str) -> Vec<String> {
    let schema = resolve(root, schema);
    let mut found = Vec::new();
    if let Some(expected) = schema.get("type") {
        let names: Vec<&str> = match expected {
            Value::String(name) => vec![name.as_str()],
            Value::Array(list) => list.iter().filter_map(Value::as_str).collect(),
            _ => panic!("bad type keyword"),
        };
        if !names.iter().any(|name| type_matches(name, instance)) {
            return vec![format!("{path}: expected {names:?}")];
        }
    }
    if let Some(constant) = schema.get("const")
        && constant != instance
    {
        found.push(format!("{path}: expected const {constant}"));
    }
    if let Some(allowed) = schema.get("enum").and_then(Value::as_array)
        && !allowed.contains(instance)
    {
        found.push(format!("{path}: not in enum"));
    }
    if let (Some(min), Some(text)) = (
        schema.get("minLength").and_then(Value::as_u64),
        instance.as_str(),
    ) && (text.chars().count() as u64) < min
    {
        found.push(format!("{path}: shorter than {min}"));
    }
    if let (Some(max), Some(text)) = (
        schema.get("maxLength").and_then(Value::as_u64),
        instance.as_str(),
    ) && (text.chars().count() as u64) > max
    {
        found.push(format!("{path}: longer than {max}"));
    }
    if let (Some(min), Some(number)) = (
        schema.get("exclusiveMinimum").and_then(Value::as_f64),
        instance.as_f64(),
    ) && number <= min
    {
        found.push(format!("{path}: not above {min}"));
    }
    if let Some(options) = schema.get("oneOf").and_then(Value::as_array) {
        let matching = options
            .iter()
            .filter(|option| check(root, option, instance, path).is_empty())
            .count();
        if matching != 1 {
            found.push(format!("{path}: matches {matching} of oneOf"));
        }
    }
    if let (Some(pattern), Some(text)) = (
        schema.get("pattern").and_then(Value::as_str),
        instance.as_str(),
    ) && !regex::Regex::new(pattern).is_ok_and(|compiled| compiled.is_match(text))
    {
        found.push(format!("{path}: does not match {pattern}"));
    }
    if let (Some(min), Some(number)) = (
        schema.get("minimum").and_then(Value::as_f64),
        instance.as_f64(),
    ) && number < min
    {
        found.push(format!("{path}: below {min}"));
    }
    if let (Some(max), Some(number)) = (
        schema.get("maximum").and_then(Value::as_f64),
        instance.as_f64(),
    ) && number > max
    {
        found.push(format!("{path}: above {max}"));
    }
    if let Some(items) = instance.as_array() {
        if let Some(min) = schema.get("minItems").and_then(Value::as_u64)
            && (items.len() as u64) < min
        {
            found.push(format!("{path}: fewer than {min} items"));
        }
        if let Some(max) = schema.get("maxItems").and_then(Value::as_u64)
            && (items.len() as u64) > max
        {
            found.push(format!("{path}: more than {max} items"));
        }
        if let Some(item_schema) = schema.get("items") {
            for (index, item) in items.iter().enumerate() {
                found.extend(check(root, item_schema, item, &format!("{path}/{index}")));
            }
        }
    }
    if let Some(object) = instance.as_object() {
        let properties = schema.get("properties").and_then(Value::as_object);
        if let Some(max) = schema.get("maxProperties").and_then(Value::as_u64)
            && (object.len() as u64) > max
        {
            found.push(format!("{path}: more than {max} members"));
        }
        if let Some(required) = schema.get("required").and_then(Value::as_array) {
            for key in required.iter().filter_map(Value::as_str) {
                if !object.contains_key(key) {
                    found.push(format!("{path}: missing {key}"));
                }
            }
        }
        let name_pattern = schema
            .get("propertyNames")
            .and_then(|names| names.get("pattern"))
            .and_then(Value::as_str);
        for (key, value) in object {
            let child = format!("{path}/{key}");
            if let Some(pattern) = name_pattern
                && !regex::Regex::new(pattern).is_ok_and(|compiled| compiled.is_match(key))
            {
                found.push(format!("{child}: name does not match {pattern}"));
            }
            match properties.and_then(|props| props.get(key)) {
                Some(property) => found.extend(check(root, property, value, &child)),
                None => match schema.get("additionalProperties") {
                    Some(Value::Bool(false)) => found.push(format!("{child}: not allowed")),
                    Some(extra @ Value::Object(_)) => {
                        found.extend(check(root, extra, value, &child))
                    }
                    _ => {}
                },
            }
        }
    }
    found
}
