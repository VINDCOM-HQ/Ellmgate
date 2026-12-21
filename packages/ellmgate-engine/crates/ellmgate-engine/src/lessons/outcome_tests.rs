use super::*;
use crate::improvement::checks::CheckCounts;
use crate::lessons::record::{Evidence, LIFETIME_MS, Provenance};

fn lesson(wins: u16, losses: u16) -> Lesson {
    Lesson {
        id: String::from("lsn_0000000000000001"),
        workspace: String::from("ws"),
        persona: String::from("build"),
        kind: crate::lessons::kinds::LessonKind::NarrowSearchScope,
        subject: None,
        status: crate::lessons::record::LessonStatus::Kept,
        evidence: Evidence {
            loop_id: String::from("lp"),
            session_id: String::from("sn"),
            candidate: 0,
        },
        provenance: Provenance {
            persona: String::from("build"),
            harness_version: 1,
            model: String::from("m"),
            provider: String::from("p"),
            date: 1,
        },
        created_at: 1,
        updated_at: 1,
        expires_at: LIFETIME_MS,
        kept_at: Some(1),
        wins,
        losses,
        retired: false,
    }
}

#[test]
fn a_turn_goes_worse_on_a_limit_stop_or_a_failing_last_check() {
    let clean = CheckCounts::default();
    let failing = CheckCounts {
        passed: 2,
        failed: 1,
        last_failed: true,
    };
    let recovered = CheckCounts {
        passed: 1,
        failed: 1,
        last_failed: false,
    };
    assert_eq!(verdict("stop", clean), Verdict::Neutral);
    assert_eq!(verdict("length", clean), Verdict::Worse);
    assert_eq!(verdict("stop", failing), Verdict::Worse);
    assert_eq!(verdict("stop", recovered), Verdict::Better);
}

#[test]
fn scoring_retires_a_lesson_after_two_losses_that_outnumber_wins() {
    let once = scored(&lesson(0, 0), Verdict::Worse, 5);
    assert_eq!((once.wins, once.losses, once.retired), (0, 1, false));
    let twice = scored(&once, Verdict::Worse, 6);
    assert!(twice.retired);
    let balanced = scored(&lesson(2, 1), Verdict::Worse, 7);
    assert_eq!(
        (balanced.wins, balanced.losses, balanced.retired),
        (2, 2, false)
    );
    assert_eq!(scored(&lesson(0, 0), Verdict::Better, 8).wins, 1);
}

#[test]
fn an_undo_turns_a_win_into_a_loss() {
    let undone = undone(&lesson(1, 1), Verdict::Better, 9);
    assert_eq!((undone.wins, undone.losses, undone.retired), (0, 2, true));
}

fn stored_lesson(workspace: &str) -> Lesson {
    Lesson {
        workspace: workspace.to_string(),
        expires_at: crate::clock::now_ms() + LIFETIME_MS,
        ..lesson(0, 0)
    }
}

fn finish_turn(state: &AppState, directory: &str, session_id: &str, finish: &str) {
    crate::session::update_message(
        state,
        directory,
        &serde_json::json!({
            "id": crate::id_mint::mint_string(crate::id_mint::EidKind::Message),
            "sessionId": session_id,
            "role": "assistant",
            "agent": "build",
            "finish": finish,
            "time": { "created": crate::clock::now_ms() },
        }),
    );
    crate::session::set_status(directory, session_id, "idle");
}

async fn settled(session_id: &str) {
    let waited = tokio::time::timeout(std::time::Duration::from_secs(20), async {
        while tracked(session_id) {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    })
    .await;
    assert!(waited.is_ok(), "the turn outcome was recorded");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_worse_turns_retire_a_used_lesson_and_audit_it() {
    let dir = ellmgate_safe_remove::ScratchDir::new("ellmgate-lesson-outcome")
        .unwrap_or_else(|error| panic!("{error}"));
    let state = AppState {
        client: reqwest::Client::new(),
        storage: crate::storage::Storage::at(dir.path().join("storage")),
    };
    let workspace_dir = dir.path().join("ws");
    std::fs::create_dir_all(&workspace_dir).unwrap_or_else(|error| panic!("{error}"));
    let directory = workspace_dir.to_string_lossy().into_owned();
    let workspace = crate::memory::workspace_key(&directory);
    let kept = stored_lesson(&workspace);
    super::super::store::write(&state.storage, &kept).unwrap_or_else(|error| panic!("{error:?}"));
    let project = crate::project::resolve_project_id(&directory);
    let record = crate::session::create_session(&state, &directory, &project, None, None, None);
    let session_id = record["id"].as_str().unwrap_or_default().to_string();
    let mut events = crate::event_hub::subscribe();
    for _ in 0..2 {
        used(Used {
            state: &state,
            directory: &directory,
            workspace: &workspace,
            session_id: &session_id,
            ids: vec![kept.id.clone()],
        });
        finish_turn(&state, &directory, &session_id, "length");
        settled(&session_id).await;
    }
    let after =
        super::super::store::listed(&state.storage, &workspace, None, crate::clock::now_ms());
    assert_eq!(after.len(), 1);
    assert_eq!((after[0].losses, after[0].retired), (2, true));
    let mut retired = false;
    while let Ok(notice) = events.try_recv() {
        if notice.kind == Some(EventKind::HarnessAudit)
            && notice.payload["properties"]["action"] == "lesson_retired"
        {
            retired = true;
        }
    }
    assert!(retired, "the retirement is audited");
}

#[test]
fn a_use_without_checks_is_neutral_and_only_a_passing_last_check_wins() {
    let none = CheckCounts::default();
    let passing = CheckCounts {
        passed: 1,
        failed: 0,
        last_failed: false,
    };
    assert_eq!(verdict("stop", none), Verdict::Neutral);
    assert_eq!(verdict("stop", passing), Verdict::Better);
    assert_eq!(verdict("length", passing), Verdict::Worse);
    let kept = scored(&lesson(0, 0), Verdict::Neutral, 3);
    assert_eq!((kept.wins, kept.losses), (0, 0));
}

fn judged_at(at: u64) -> Judged {
    Judged {
        state: AppState {
            client: reqwest::Client::new(),
            storage: crate::storage::Storage::at(std::env::temp_dir().join("ellmgate-judged")),
        },
        directory: String::from("/judged"),
        workspace: String::from("ws"),
        ids: Vec::new(),
        messages: Vec::new(),
        verdict: Verdict::Better,
        at,
    }
}

#[test]
fn judged_turns_are_bounded_in_number_and_age() {
    let mut ledger = Ledger::default();
    for index in 0..JUDGED_LIMIT + 10 {
        let at = 1_000 + u64::try_from(index).unwrap_or(u64::MAX);
        remember_judged(&mut ledger, &format!("sn_{index}"), judged_at(at));
    }
    assert_eq!(ledger.judged.len(), JUDGED_LIMIT);
    assert!(!ledger.judged.contains_key("sn_0"));
    assert!(
        ledger
            .judged
            .contains_key(&format!("sn_{}", JUDGED_LIMIT + 9))
    );
    remember_judged(
        &mut ledger,
        "sn_late",
        judged_at(1_000 + JUDGED_FOR_MS + 600),
    );
    assert_eq!(ledger.judged.len(), 1);
    assert!(ledger.judged.contains_key("sn_late"));
}
