use super::*;
use crate::ids::IdKind;

#[test]
fn minted_ids_are_eid1_of_their_kind_and_accepted_by_route_validation() {
    for (kind, tag, id_kind) in [
        (EidKind::Session, "sn_", IdKind::Session),
        (EidKind::Message, "mg_", IdKind::Message),
        (EidKind::Block, "bk_", IdKind::Part),
        (EidKind::Checkpoint, "cp_", IdKind::Checkpoint),
        (EidKind::Terminal, "tm_", IdKind::Pty),
    ] {
        let id = mint_string(kind);
        assert!(id.starts_with(tag), "{id}");
        assert_eq!(id.len(), 29);
        assert!(id_kind.accepts(&id), "{id}");
        assert!(ellmgate_eid::is_eid(&id, kind));
    }
}

#[test]
fn ids_minted_in_one_process_sort_in_creation_order() {
    let minted: Vec<String> = (0..2000).map(|_| mint_string(EidKind::Message)).collect();
    let mut sorted = minted.clone();
    sorted.sort();
    assert_eq!(minted, sorted);
}

#[test]
fn the_time_field_decodes_to_the_minting_time() {
    let before = crate::clock::now_ms();
    let id = mint_string(EidKind::Block);
    let after = crate::clock::now_ms();
    let stamped = eid_time_ms(&id).unwrap_or_default();
    assert!(stamped + 1 >= before && stamped <= after + 1, "{stamped}");
}

#[test]
fn scratch_tokens_are_distinct_hex() {
    let first = scratch_token();
    assert_eq!(first.len(), 24);
    assert!(first.bytes().all(|byte| byte.is_ascii_hexdigit()));
    assert_ne!(first, scratch_token());
}

#[test]
fn fallback_fill_differs_between_calls() {
    let mut first = [0u8; 48];
    let mut second = [0u8; 48];
    fill_from_clock_and_sequence(&mut first);
    fill_from_clock_and_sequence(&mut second);
    assert_ne!(first, second);
    assert_ne!(first[..32], first[32..]);
}

#[test]
fn uuid_v4_values_are_distinct() {
    assert_ne!(uuid_v4(), uuid_v4());
}

fn principal(tenant: &str, subject: &str) -> GatewayPrincipal {
    GatewayPrincipal {
        tenant: String::from(tenant),
        subject: String::from(subject),
    }
}

#[test]
fn gateway_session_id_is_rfc4122_v5_of_the_principal_scoped_name() {
    let owner = principal("tenant-a", "user-1");
    assert_eq!(
        gateway_session_id(&owner, "sn_abc123"),
        uuid_v5_url("urn:ellmgate:engine-session:8:tenant-a6:user-19:sn_abc123")
    );
}

#[test]
fn gateway_session_id_is_stable_per_session_and_distinct_across_sessions() {
    let owner = principal("tenant-a", "user-1");
    let first = gateway_session_id(&owner, "sn_one");
    assert_eq!(first, gateway_session_id(&owner, "sn_one"));
    assert_ne!(first, gateway_session_id(&owner, "sn_two"));
    assert_eq!(first.as_bytes()[14], b'5');
}

#[test]
fn gateway_session_id_never_collides_across_users_or_tenants() {
    let base = gateway_session_id(&principal("tenant-a", "user-1"), "sn_shared");
    assert_ne!(
        base,
        gateway_session_id(&principal("tenant-a", "user-2"), "sn_shared")
    );
    assert_ne!(
        base,
        gateway_session_id(&principal("tenant-b", "user-1"), "sn_shared")
    );
    assert_ne!(
        gateway_session_id(&principal("ab", "c"), "sn_x"),
        gateway_session_id(&principal("a", "bc"), "sn_x")
    );
}

#[test]
fn compaction_session_id_is_stable_and_distinct_from_the_conversation_id() {
    let owner = principal("tenant-a", "user-1");
    let conversation = gateway_session_id(&owner, "sn_one");
    let compaction = gateway_compaction_session_id(&owner, "sn_one");
    assert_ne!(conversation, compaction);
    assert_eq!(compaction, gateway_compaction_session_id(&owner, "sn_one"));
    assert_eq!(compaction.as_bytes()[14], b'5');
}
