use serde_json::Value;

const VECTORS: &str =
    include_str!("../../../../../platform-core/src/schemas/policy-hierarchy.vectors.json");

const ACTIONS: [&str; 4] = ["allow", "ask", "ask_every_time", "deny"];

fn normalise(action: &str) -> &str {
    if action == "ask_allow_session" {
        "ask"
    } else {
        action
    }
}

fn strictness(action: &str) -> usize {
    ACTIONS
        .iter()
        .position(|candidate| *candidate == action)
        .unwrap_or(ACTIONS.len())
}

fn text<'a>(value: &'a Value, pointer: &str) -> Option<&'a str> {
    value.pointer(pointer).and_then(Value::as_str)
}

fn resolve(input: &Value) -> (String, bool, String) {
    if text(input, "/contract") == Some("unsupported") {
        return (String::from("deny"), false, String::from("engine_contract"));
    }
    let mut candidates: Vec<(String, String)> = Vec::new();
    match text(input, "/elevated") {
        Some("refuse") => candidates.push((String::from("deny"), String::from("elevated"))),
        Some("approve") => {
            candidates.push((String::from("ask_every_time"), String::from("elevated")))
        }
        _ => {}
    }
    if text(input, "/builtIn") == Some("deny") {
        candidates.push((String::from("deny"), String::from("built_in")));
    }
    if let Some(control) = text(input, "/controls") {
        candidates.push((control.to_string(), String::from("control")));
    }
    match text(input, "/custom/action") {
        Some(action) => {
            candidates.push((normalise(action).to_string(), String::from("custom_rule")))
        }
        None => candidates.push((
            normalise(text(input, "/fallback/action").unwrap_or("ask")).to_string(),
            text(input, "/fallback/source")
                .unwrap_or("default")
                .to_string(),
        )),
    }
    for tightener in input
        .get("tighteners")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
    {
        candidates.push((
            normalise(text(&tightener, "/action").unwrap_or("deny")).to_string(),
            text(&tightener, "/source")
                .unwrap_or("tightener")
                .to_string(),
        ));
    }
    let decided = candidates
        .into_iter()
        .reduce(|current, candidate| {
            if strictness(&candidate.0) > strictness(&current.0) {
                candidate
            } else {
                current
            }
        })
        .unwrap_or((String::from("deny"), String::from("engine_contract")));
    let session = decided.0 == "ask";
    (decided.0, session, decided.1)
}

#[test]
fn the_engine_reference_resolves_every_shared_hierarchy_vector() {
    let vectors: Value = serde_json::from_str(VECTORS).expect("the vectors are JSON");
    let order: Vec<&str> = vectors["strictness"]
        .as_array()
        .expect("strictness")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert_eq!(order, ACTIONS);
    let cases = vectors["vectors"].as_array().expect("vectors");
    assert!(cases.len() >= 15);
    for case in cases {
        let (action, session, source) = resolve(&case["input"]);
        let name = case["name"].as_str().unwrap_or_default();
        assert_eq!(
            Some(action.as_str()),
            text(case, "/expect/action"),
            "{name}"
        );
        assert_eq!(
            Some(session),
            case.pointer("/expect/allowForSession")
                .and_then(Value::as_bool),
            "{name}"
        );
        assert_eq!(
            Some(source.as_str()),
            text(case, "/expect/source"),
            "{name}"
        );
    }
}
