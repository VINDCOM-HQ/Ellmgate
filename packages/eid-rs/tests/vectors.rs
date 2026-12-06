use std::collections::BTreeMap;

use ellmgate_eid::{
    ALPHABET, Eid, EidClock, EidKind, EidStamp, MAX_SEQUENCE, MAX_TIME_MS, compose, eid_time_ms,
    is_eid,
};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Vectors {
    format: String,
    alphabet: String,
    tags: BTreeMap<String, String>,
    max_time_ms: u64,
    max_sequence: u16,
    encode: Vec<EncodeVector>,
    invalid: Vec<String>,
    clock: Vec<ClockVector>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EncodeVector {
    tag: String,
    time_ms: u64,
    sequence: u16,
    random: String,
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StampVector {
    time_ms: u64,
    sequence: u16,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ClockStep {
    wall_ms: u64,
    time_ms: u64,
    sequence: u16,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ClockVector {
    name: String,
    start: Option<StampVector>,
    steps: Vec<ClockStep>,
}

fn load_vectors() -> Result<Vectors, Box<dyn std::error::Error>> {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/vectors.json");
    let text = std::fs::read_to_string(path)?;
    Ok(serde_json::from_str(&text)?)
}

#[test]
fn constants_match_vectors() {
    let vectors = load_vectors().unwrap();
    assert_eq!(vectors.format, "EID1");
    assert_eq!(vectors.alphabet.as_bytes(), ALPHABET);
    assert_eq!(vectors.max_time_ms, MAX_TIME_MS);
    assert_eq!(vectors.max_sequence, MAX_SEQUENCE);
    assert_eq!(vectors.tags.len(), EidKind::ALL.len());
    EidKind::ALL.into_iter().for_each(|kind| {
        assert_eq!(
            vectors.tags.get(kind.name()).map(String::as_str),
            Some(kind.tag())
        );
    });
}

#[test]
fn encode_vectors_round_trip() {
    let vectors = load_vectors().unwrap();
    vectors.encode.iter().for_each(|vector| {
        let kind = EidKind::from_tag(&vector.tag).unwrap();
        let random = u128::from_str_radix(&vector.random, 16).unwrap();
        let eid = Eid::from_parts(kind, vector.time_ms, vector.sequence, random).unwrap();
        assert_eq!(eid.to_string(), vector.id);
        let stamp = EidStamp::new(vector.time_ms, vector.sequence).unwrap();
        assert_eq!(compose(kind, stamp, random), eid);
        let parsed = Eid::parse(&vector.id).unwrap();
        assert_eq!(parsed, eid);
        assert_eq!(parsed.random(), random);
        assert!(is_eid(&vector.id, kind));
        assert_eq!(eid_time_ms(&vector.id), Some(vector.time_ms));
    });
}

#[test]
fn encode_vectors_sort_by_parts() {
    let vectors = load_vectors().unwrap();
    let mut by_parts: Vec<&EncodeVector> = vectors.encode.iter().collect();
    by_parts.sort_by_key(|vector| {
        (
            vector.time_ms,
            vector.sequence,
            u128::from_str_radix(&vector.random, 16).unwrap(),
        )
    });
    let bodies: Vec<&str> = by_parts.iter().map(|vector| &vector.id[3..]).collect();
    assert!(bodies.windows(2).all(|pair| pair[0] <= pair[1]));
}

#[test]
fn invalid_vectors_are_rejected() {
    let vectors = load_vectors().unwrap();
    vectors.invalid.iter().for_each(|value| {
        assert!(Eid::parse(value).is_err(), "accepted {value:?}");
        assert_eq!(eid_time_ms(value), None);
        assert!(EidKind::ALL.into_iter().all(|kind| !is_eid(value, kind)));
    });
}

#[test]
fn clock_vectors_replay() {
    let vectors = load_vectors().unwrap();
    vectors.clock.iter().for_each(|vector| {
        let start = vector
            .start
            .as_ref()
            .map(|stamp| EidStamp::new(stamp.time_ms, stamp.sequence).unwrap());
        let mut clock = start.map_or_else(EidClock::new, EidClock::starting_at);
        vector.steps.iter().for_each(|step| {
            let issued = clock.issue(step.wall_ms);
            assert_eq!(
                (issued.time_ms(), issued.sequence()),
                (step.time_ms, step.sequence),
                "{}",
                vector.name
            );
        });
    });
}
