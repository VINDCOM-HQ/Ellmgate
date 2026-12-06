use std::collections::HashSet;

use crate::{
    ALPHABET, Eid, EidError, EidKind, ID_LEN, MAX_RANDOM, MAX_SEQUENCE, MAX_TIME_MS, eid_time_ms,
    is_eid, mint, mint_string,
};

fn matches_format(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == ID_LEN
        && EidKind::from_tag(&value[..2]).is_some()
        && bytes[2] == b'_'
        && bytes[3..].iter().all(|byte| ALPHABET.contains(byte))
}

#[test]
fn every_kind_has_a_unique_two_letter_tag() {
    let tags: HashSet<_> = EidKind::ALL.iter().map(|kind| kind.tag()).collect();
    assert_eq!(tags.len(), EidKind::ALL.len());
    assert!(EidKind::ALL.iter().all(|kind| kind.tag().len() == 2));
    assert!(
        EidKind::ALL
            .iter()
            .all(|kind| EidKind::from_tag(kind.tag()) == Some(*kind))
    );
    assert!(
        EidKind::ALL
            .iter()
            .all(|kind| EidKind::from_name(kind.name()) == Some(*kind))
    );
}

#[test]
fn alphabet_is_in_ascii_order() {
    assert!(ALPHABET.windows(2).all(|pair| pair[0] < pair[1]));
}

#[test]
fn minted_ids_match_the_format_and_round_trip() {
    EidKind::ALL.into_iter().for_each(|kind| {
        let value = mint_string(kind);
        assert!(matches_format(&value), "{value}");
        assert!(value.starts_with(kind.tag()));
        assert!(is_eid(&value, kind));
        let parsed = Eid::parse(&value).unwrap();
        assert_eq!(parsed.kind(), kind);
        assert_eq!(parsed.to_string(), value);
        assert_eq!(value.parse::<Eid>().unwrap(), parsed);
    });
}

#[test]
fn minted_time_is_close_to_wall_time() {
    let before = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    let eid = mint(EidKind::Message);
    let after = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    assert!(eid.time_ms() >= before);
    assert!(eid.time_ms() <= after + 1);
    assert_eq!(eid_time_ms(&eid.to_string()), Some(eid.time_ms()));
}

#[test]
fn lexical_order_equals_mint_order_over_one_million_mints() {
    let minted: Vec<String> = (0..1_000_000)
        .map(|_| mint_string(EidKind::Block))
        .collect();
    assert!(minted.windows(2).all(|pair| pair[0] < pair[1]));
}

#[test]
fn concurrent_mints_are_unique() {
    let handles: Vec<_> = (0..8)
        .map(|_| {
            std::thread::spawn(|| {
                (0..20_000)
                    .map(|_| mint_string(EidKind::Message))
                    .collect::<Vec<_>>()
            })
        })
        .collect();
    let all: Vec<String> = handles
        .into_iter()
        .flat_map(|handle| handle.join().unwrap())
        .collect();
    let unique: HashSet<_> = all.iter().collect();
    assert_eq!(unique.len(), all.len());
}

#[test]
fn ord_matches_string_order() {
    let ids: Vec<Eid> = EidKind::ALL
        .into_iter()
        .flat_map(|kind| (0..50).map(move |_| mint(kind)))
        .collect();
    ids.iter().for_each(|left| {
        ids.iter().for_each(|right| {
            assert_eq!(left.cmp(right), left.to_string().cmp(&right.to_string()));
        });
    });
}

#[test]
fn parse_kind_reports_the_wrong_kind() {
    let value = mint_string(EidKind::Session);
    assert_eq!(
        Eid::parse_kind(&value, EidKind::Message),
        Err(EidError::WrongKind {
            expected: EidKind::Message,
            found: EidKind::Session,
        })
    );
    assert!(!is_eid(&value, EidKind::Message));
}

#[test]
fn from_parts_rejects_out_of_range_values() {
    assert_eq!(
        Eid::from_parts(EidKind::Session, MAX_TIME_MS + 1, 0, 0),
        Err(EidError::TimeOutOfRange)
    );
    assert_eq!(
        Eid::from_parts(EidKind::Session, 0, MAX_SEQUENCE + 1, 0),
        Err(EidError::SequenceOutOfRange)
    );
    assert_eq!(
        Eid::from_parts(EidKind::Session, 0, 0, MAX_RANDOM + 1),
        Err(EidError::RandomOutOfRange)
    );
}

#[test]
fn parse_rejects_each_malformation_with_a_specific_error() {
    let valid = mint_string(EidKind::Checkpoint);
    let body = &valid[3..];
    assert_eq!(Eid::parse(""), Err(EidError::Length));
    assert_eq!(Eid::parse(&format!("cp-{body}")), Err(EidError::Separator));
    assert_eq!(Eid::parse(&format!("zz_{body}")), Err(EidError::UnknownTag));
    assert_eq!(
        Eid::parse(&format!("cp_{}", body.to_uppercase())),
        Err(EidError::InvalidCharacter)
    );
    assert_eq!(
        Eid::parse(&format!("cp_{}é", &body[..24])),
        Err(EidError::InvalidCharacter)
    );
}

#[test]
fn error_messages_are_readable() {
    let message = EidError::WrongKind {
        expected: EidKind::Block,
        found: EidKind::ToolCall,
    }
    .to_string();
    assert_eq!(message, "identifier is a toolCall id, expected a block id");
}
