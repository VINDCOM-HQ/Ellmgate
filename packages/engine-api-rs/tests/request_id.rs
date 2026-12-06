use ellmgate_engine_api::request_id::{is_uuid_v7, uuid_v7};

#[test]
fn the_timestamp_fills_the_first_48_bits() {
    assert_eq!(
        uuid_v7(0x0192_f1c2_7a4e, [0xFF; 10]),
        "0192f1c2-7a4e-7fff-bfff-ffffffffffff"
    );
    assert_eq!(uuid_v7(0, [0; 10]), "00000000-0000-7000-8000-000000000000");
}

#[test]
fn generated_ids_are_version_7_and_sort_by_time() {
    let early = uuid_v7(1_000, [0x5A; 10]);
    let late = uuid_v7(2_000, [0x00; 10]);
    assert!(is_uuid_v7(&early));
    assert!(is_uuid_v7(&late));
    assert!(early < late);
}

#[test]
fn other_shapes_are_not_version_7() {
    for value in [
        "11111111-2222-4333-8444-555555555555",
        "0192F1C2-7A4E-7B1D-9C3A-5E6F7A8B9C0D",
        "0192f1c2-7a4e-7b1d-cc3a-5e6f7a8b9c0d",
        "not-a-uuid",
        "",
    ] {
        assert!(!is_uuid_v7(value), "{value}");
    }
}
