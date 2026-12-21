use std::collections::HashMap;

use serde_json::{Value, json};

use super::{MAX_RUNS, descendants, first_descendants};

fn session(id: &str, parent: &str, created: u64) -> Value {
    json!({ "id": id, "parentId": parent, "time": { "created": created } })
}

fn ids(found: &[(String, Value)]) -> Vec<String> {
    found
        .iter()
        .map(|(parent, record)| format!("{parent}>{}", record["id"].as_str().unwrap_or_default()))
        .collect()
}

fn walk(tree: &HashMap<&str, Vec<Value>>, root: &str) -> Vec<(String, Value)> {
    descendants(root, &|id: &str| tree.get(id).cloned().unwrap_or_default())
}

#[test]
fn parents_come_before_their_children_oldest_first() {
    let tree = HashMap::from([
        (
            "root",
            vec![session("b", "root", 20), session("a", "root", 10)],
        ),
        ("a", vec![session("a2", "a", 15)]),
        ("a2", vec![session("a3", "a2", 16)]),
    ]);
    assert_eq!(
        ids(&walk(&tree, "root")),
        ["root>a", "a>a2", "a2>a3", "root>b"]
    );
}

#[test]
fn a_session_without_sub_agents_has_an_empty_tree() {
    let tree = HashMap::new();
    assert!(walk(&tree, "root").is_empty());
}

#[test]
fn a_loop_in_stored_parents_never_repeats_a_session() {
    let tree = HashMap::from([
        ("root", vec![session("a", "root", 1)]),
        ("a", vec![session("root", "a", 2), session("a", "a", 3)]),
    ]);
    assert_eq!(ids(&walk(&tree, "root")), ["root>a"]);
}

#[test]
fn only_the_newest_runs_are_kept_past_the_cap() {
    let children: Vec<Value> = (0..MAX_RUNS + 5)
        .map(|index| session(&format!("c{index:04}"), "root", index as u64))
        .collect();
    let tree = HashMap::from([("root", children)]);
    let found = walk(&tree, "root");
    assert_eq!(found.len(), MAX_RUNS);
    assert_eq!(found[0].1["id"], "c0005");
    assert_eq!(found[MAX_RUNS - 1].1["id"], format!("c{:04}", MAX_RUNS + 4));
}

#[test]
fn a_bounded_walk_stops_reading_once_it_has_found_enough() {
    let children: Vec<Value> = (0..MAX_RUNS + 5)
        .map(|index| session(&format!("c{index:04}"), "root", index as u64))
        .collect();
    let reads = std::cell::Cell::new(0_usize);
    let children_of = |id: &str| {
        reads.set(reads.get() + 1);
        if id == "root" {
            children.clone()
        } else {
            vec![session(&format!("{id}-child"), id, 0)]
        }
    };
    let found = first_descendants("root", &children_of, 3);
    assert_eq!(
        ids(&found),
        [
            "root>c0000",
            "c0000>c0000-child",
            "c0000-child>c0000-child-child"
        ]
    );
    assert_eq!(reads.get(), 3);
}

#[test]
fn a_bounded_walk_of_a_small_tree_finds_what_the_full_walk_finds() {
    let tree = HashMap::from([
        (
            "root",
            vec![session("b", "root", 20), session("a", "root", 10)],
        ),
        ("a", vec![session("a2", "a", 15)]),
    ]);
    let bounded = first_descendants(
        "root",
        &|id: &str| tree.get(id).cloned().unwrap_or_default(),
        MAX_RUNS,
    );
    assert_eq!(ids(&bounded), ids(&walk(&tree, "root")));
}
