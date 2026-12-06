use super::*;
use crate::enrollment::record::{RecordSource, VerifiedRecord};

const V1_FIXTURE: &str = include_str!("fixtures/trust-anchor-v1.json");
const DEPLOYMENT_A: &str = "11111111-1111-4111-8111-111111111111";
const DEPLOYMENT_B: &str = "33333333-3333-4333-8333-333333333333";
const ENROLMENT_1: &str = "44444444-4444-4444-8444-444444444444";
const ENROLMENT_2: &str = "55555555-5555-4555-8555-555555555555";

fn key(letter: char) -> PublicKey {
    PublicKey {
        kid: format!("k1_{}", letter.to_string().repeat(16)),
        public_key: letter.to_string().repeat(43),
    }
}

fn record(enrollment_id: &str, deployment_id: &str, enrolled_at: u64) -> VerifiedRecord {
    VerifiedRecord {
        enrollment_id: enrollment_id.to_string(),
        deployment_id: deployment_id.to_string(),
        key: key('R'),
        enrolled_at,
        source: RecordSource::Machine,
    }
}

fn bound(deployment: &str, issued_at: u64) -> TrustAnchor {
    TrustAnchor {
        deployment_id: Some(deployment.to_string()),
        user_id: Some(String::from("user-1")),
        issued_at,
        ..TrustAnchor::from_key(key('A'))
    }
}

#[test]
fn a_version_one_anchor_is_refused() {
    let earlier: TrustAnchor = serde_json::from_str(V1_FIXTURE).expect("shape parses");
    assert_eq!(earlier.v, 1);
    assert_eq!(earlier.deployment_id, None);
    assert!(!earlier.is_valid());
    let written = serde_json::to_value(bound(DEPLOYMENT_A, 1)).expect("serialise");
    assert_eq!(written["v"], ANCHOR_VERSION);
    assert_eq!(written["deploymentId"], DEPLOYMENT_A);
    assert!(written.get("tenantId").is_none());
}

#[test]
fn malformed_anchors_are_rejected() {
    let valid = bound(DEPLOYMENT_A, 5);
    assert!(valid.is_valid());
    assert!(
        !TrustAnchor {
            v: 3,
            ..valid.clone()
        }
        .is_valid()
    );
    assert!(
        !TrustAnchor {
            keys: vec![],
            ..valid.clone()
        }
        .is_valid()
    );
    assert!(
        !TrustAnchor {
            deployment_id: Some(String::new()),
            ..valid.clone()
        }
        .is_valid()
    );
    assert!(
        !TrustAnchor {
            retired_enrollments: vec![String::from("not-a-uuid")],
            ..valid.clone()
        }
        .is_valid()
    );
    assert!(
        !TrustAnchor {
            retired_enrollments: vec![ENROLMENT_1.to_string(); MAX_RETIRED_ENROLLMENTS + 1],
            ..valid.clone()
        }
        .is_valid()
    );
    assert!(
        !TrustAnchor {
            pinned_from: Some(PinnedFrom {
                enrollment_id: None,
                kid: String::from("bad"),
                enrolled_at: None,
            }),
            ..valid
        }
        .is_valid()
    );
    assert!(
        !serde_json::from_str::<TrustAnchor>(
            r#"{"v":1,"tenantId":"a","deploymentId":"b","keys":[]}"#
        )
        .expect("shape parses")
        .is_valid()
    );
}

#[test]
fn a_record_re_roots_only_when_it_is_a_new_later_enrolment() {
    let pinned = bound(DEPLOYMENT_A, 9);
    assert!(pinned.accepts_reroot_to(&record(ENROLMENT_1, DEPLOYMENT_B, 100)));

    let enrolled = TrustAnchor::from_record(&record(ENROLMENT_1, DEPLOYMENT_B, 100), Some(&pinned));
    assert!(!enrolled.accepts_reroot_to(&record(ENROLMENT_1, DEPLOYMENT_B, 100)));
    assert!(!enrolled.accepts_reroot_to(&record(ENROLMENT_2, DEPLOYMENT_A, 99)));
    assert!(!enrolled.accepts_reroot_to(&record(ENROLMENT_2, DEPLOYMENT_A, 100)));
    assert!(enrolled.accepts_reroot_to(&record(ENROLMENT_2, DEPLOYMENT_A, 101)));

    let rerooted =
        TrustAnchor::from_record(&record(ENROLMENT_2, DEPLOYMENT_A, 101), Some(&enrolled));
    assert_eq!(rerooted.retired_enrollments, vec![ENROLMENT_1.to_string()]);
    assert!(!rerooted.accepts_reroot_to(&record(ENROLMENT_1, DEPLOYMENT_B, 500)));
}

#[test]
fn an_anchor_from_a_record_is_bound_to_its_deployment_and_enrolment() {
    let previous = TrustAnchor {
        retired_enrollments: vec![ENROLMENT_2.to_string()],
        ..bound(DEPLOYMENT_A, 50)
    };
    let anchor = TrustAnchor::from_record(&record(ENROLMENT_1, DEPLOYMENT_B, 100), Some(&previous));
    assert!(anchor.is_valid());
    assert_eq!(anchor.v, ANCHOR_VERSION);
    assert_eq!(anchor.deployment_id.as_deref(), Some(DEPLOYMENT_B));
    assert_eq!(anchor.keys, vec![key('R')]);
    assert_eq!(anchor.user_id, None);
    assert_eq!(anchor.issued_at, 0);
    assert_eq!(
        anchor.pinned_from,
        Some(PinnedFrom {
            enrollment_id: Some(ENROLMENT_1.to_string()),
            kid: key('R').kid,
            enrolled_at: Some(100),
        })
    );
    assert_eq!(anchor.retired_enrollments, vec![ENROLMENT_2.to_string()]);
}

#[test]
fn the_retired_enrolment_list_is_bounded_and_keeps_the_newest() {
    let mut anchor = TrustAnchor::from_record(&record(ENROLMENT_1, DEPLOYMENT_A, 1), None);
    for index in 0..(MAX_RETIRED_ENROLLMENTS + 3) {
        let id = format!("{index:08x}-0000-4000-8000-000000000000");
        anchor =
            TrustAnchor::from_record(&record(&id, DEPLOYMENT_A, 2 + index as u64), Some(&anchor));
    }
    assert!(anchor.is_valid());
    assert_eq!(anchor.retired_enrollments.len(), MAX_RETIRED_ENROLLMENTS);
    assert!(
        !anchor
            .retired_enrollments
            .contains(&ENROLMENT_1.to_string())
    );
}

#[test]
fn committing_a_verified_anchor_never_changes_a_bound_deployment_or_rolls_back() {
    let stored = TrustAnchor::from_record(&record(ENROLMENT_1, DEPLOYMENT_A, 100), None);
    let verified = TrustAnchor {
        keys: vec![key('C')],
        ..bound(DEPLOYMENT_A, 200)
    };
    let Commit::Write(written) =
        commit(Some(&stored), Some(&stored), verified.clone()).expect("commit")
    else {
        panic!("a newer verified anchor is written");
    };
    assert_eq!(written.keys, vec![key('C')]);
    assert_eq!(written.issued_at, 200);
    assert_eq!(written.user_id.as_deref(), Some("user-1"));
    assert_eq!(written.pinned_from, stored.pinned_from);

    let older = TrustAnchor {
        keys: vec![key('D')],
        ..bound(DEPLOYMENT_A, 150)
    };
    assert_eq!(
        commit(Some(&written), Some(&written), older).expect("commit"),
        Commit::Keep(written.clone())
    );

    let foreign = bound(DEPLOYMENT_B, 300);
    assert_eq!(
        commit(Some(&written), Some(&written), foreign),
        Err(CommitRefused::DeploymentChanged)
    );
}

#[test]
fn committing_the_first_anchor_records_where_trust_came_from() {
    let verified = TrustAnchor {
        pinned_from: None,
        ..bound(DEPLOYMENT_A, 10)
    };
    let Commit::Write(first_use) = commit(None, None, verified.clone()).expect("first use") else {
        panic!("first use writes");
    };
    assert_eq!(
        first_use.pinned_from,
        Some(PinnedFrom {
            enrollment_id: None,
            kid: key('A').kid,
            enrolled_at: None,
        })
    );
    let basis = TrustAnchor::from_record(&record(ENROLMENT_1, DEPLOYMENT_A, 100), None);
    let Commit::Write(from_record) = commit(None, Some(&basis), verified).expect("record") else {
        panic!("record basis writes");
    };
    assert_eq!(from_record.pinned_from, basis.pinned_from);

    let unbound = TrustAnchor {
        deployment_id: None,
        ..bound(DEPLOYMENT_A, 1)
    };
    assert!(matches!(
        commit(Some(&unbound), None, bound(DEPLOYMENT_B, 2)),
        Ok(Commit::Write(_))
    ));
}

#[test]
fn a_response_verified_against_a_superseded_anchor_is_refused() {
    let before = bound(DEPLOYMENT_A, 50);
    let rerooted = TrustAnchor::from_record(&record(ENROLMENT_1, DEPLOYMENT_A, 100), Some(&before));
    let in_flight = TrustAnchor {
        keys: vec![key('O')],
        ..bound(DEPLOYMENT_A, 60)
    };
    assert_eq!(
        commit(Some(&rerooted), Some(&before), in_flight.clone()),
        Err(CommitRefused::Superseded)
    );
    assert_eq!(
        commit(Some(&rerooted), None, in_flight.clone()),
        Err(CommitRefused::Superseded)
    );
    assert!(matches!(
        commit(Some(&rerooted), Some(&rerooted), in_flight),
        Ok(Commit::Write(_))
    ));
}

#[test]
fn a_re_root_to_the_same_deployment_keeps_the_rollback_high_water_mark() {
    let before = bound(DEPLOYMENT_A, 500);
    let same = TrustAnchor::from_record(&record(ENROLMENT_1, DEPLOYMENT_A, 100), Some(&before));
    assert_eq!(same.issued_at, 500);
    let other = TrustAnchor::from_record(&record(ENROLMENT_1, DEPLOYMENT_B, 100), Some(&before));
    assert_eq!(other.issued_at, 0);
}

fn recovery_key(letter: char) -> PublicKey {
    let public_key = format!("{}A", letter.to_string().repeat(42));
    PublicKey {
        kid: crate::config_signature::derive_kid(&public_key).expect("kid"),
        public_key,
    }
}

fn with_recovery(anchor: TrustAnchor, recovery: Option<PublicKey>) -> TrustAnchor {
    TrustAnchor { recovery, ..anchor }
}

#[test]
fn a_recovery_key_round_trips_and_is_omitted_when_absent() {
    let plain = serde_json::to_value(bound(DEPLOYMENT_A, 1)).expect("serialise");
    assert!(plain.get("recovery").is_none());
    let pinned = with_recovery(bound(DEPLOYMENT_A, 1), Some(recovery_key('Q')));
    assert!(pinned.is_valid());
    let written = serde_json::to_value(&pinned).expect("serialise");
    assert_eq!(written["recovery"]["kid"], recovery_key('Q').kid);
    let reread: TrustAnchor = serde_json::from_value(written).expect("parses");
    assert_eq!(reread, pinned);
}

#[test]
fn an_anchor_with_a_malformed_recovery_key_is_rejected() {
    let forged = PublicKey {
        kid: recovery_key('g').kid,
        public_key: recovery_key('Q').public_key,
    };
    assert!(!with_recovery(bound(DEPLOYMENT_A, 1), Some(forged)).is_valid());
    let short = PublicKey {
        kid: recovery_key('Q').kid,
        public_key: String::from("short"),
    };
    assert!(!with_recovery(bound(DEPLOYMENT_A, 1), Some(short)).is_valid());
}

#[test]
fn committing_learns_a_recovery_key_only_when_none_is_pinned() {
    let stored = bound(DEPLOYMENT_A, 10);
    let verified = with_recovery(bound(DEPLOYMENT_A, 20), Some(recovery_key('Q')));
    let Commit::Write(learned) = commit(Some(&stored), Some(&stored), verified).expect("commit")
    else {
        panic!("a newer anchor is written");
    };
    assert_eq!(learned.recovery, Some(recovery_key('Q')));
    let Commit::Write(first) = commit(
        None,
        None,
        with_recovery(bound(DEPLOYMENT_A, 1), Some(recovery_key('g'))),
    )
    .expect("first use") else {
        panic!("first use writes");
    };
    assert_eq!(first.recovery, Some(recovery_key('g')));
}

#[test]
fn committing_replaces_a_pinned_recovery_key_only_with_the_rotation_verified_against_it() {
    let stored = with_recovery(bound(DEPLOYMENT_A, 10), Some(recovery_key('Q')));
    let rotated = with_recovery(bound(DEPLOYMENT_A, 20), Some(recovery_key('g')));
    let Commit::Write(written) =
        commit(Some(&stored), Some(&stored), rotated.clone()).expect("commit")
    else {
        panic!("written");
    };
    assert_eq!(written.recovery, Some(recovery_key('g')));

    let stale_basis = with_recovery(bound(DEPLOYMENT_A, 5), Some(recovery_key('w')));
    let Commit::Write(kept) =
        commit(Some(&stored), Some(&stale_basis), rotated.clone()).expect("commit")
    else {
        panic!("written");
    };
    assert_eq!(kept.recovery, Some(recovery_key('Q')));

    let Commit::Write(kept) =
        commit(Some(&stored), Some(&bound(DEPLOYMENT_A, 5)), rotated).expect("commit")
    else {
        panic!("written");
    };
    assert_eq!(kept.recovery, Some(recovery_key('Q')));

    let Commit::Write(kept) = commit(
        Some(&stored),
        Some(&stored),
        with_recovery(bound(DEPLOYMENT_A, 30), None),
    )
    .expect("commit") else {
        panic!("written");
    };
    assert_eq!(kept.recovery, Some(recovery_key('Q')));
}

#[test]
fn a_re_root_keeps_the_recovery_key_only_for_the_same_deployment() {
    let before = with_recovery(bound(DEPLOYMENT_A, 5), Some(recovery_key('Q')));
    let same = TrustAnchor::from_record(&record(ENROLMENT_1, DEPLOYMENT_A, 100), Some(&before));
    assert_eq!(same.recovery, Some(recovery_key('Q')));
    let other = TrustAnchor::from_record(&record(ENROLMENT_1, DEPLOYMENT_B, 100), Some(&before));
    assert_eq!(other.recovery, None);
}
