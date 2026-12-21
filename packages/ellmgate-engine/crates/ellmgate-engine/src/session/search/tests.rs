use ellmgate_engine_store::SessionOrigin;
use serde_json::json;

use super::*;

#[test]
fn excerpts_match_visible_text_literally_without_crossing_rewind() {
    let entries = vec![
        json!({"info": {"id": "first", "role": "user"}, "parts": [
            {"id": "synthetic", "type": "text", "synthetic": true, "text": "synthetic-only"},
            {"id": "ignored", "type": "text", "ignored": true, "text": "ignored-only"},
            {"id": "reasoning", "type": "reasoning", "text": "reasoning-only"}
        ]}),
        json!({"info": {"id": "reply", "role": "assistant"}, "parts": [
            {"id": "answer-block", "type": "text", "text": "Use [BÉTA] in the final forecast."}
        ]}),
        json!({"info": {"id": "rewound", "role": "user"}, "parts": [
            {"id": "rewound-block", "type": "text", "text": "rewound-only"}
        ]}),
        json!({"info": {"id": "summary", "role": "assistant", "summary": true}, "parts": [
            {"id": "summary-block", "type": "text", "text": "summary-only"}
        ]}),
    ];
    let literal = |query: &str| {
        RegexBuilder::new(&regex::escape(query))
            .case_insensitive(true)
            .build()
            .unwrap()
    };

    assert_eq!(
        transcript_match(&entries, Some("rewound"), &literal("[béta]")),
        Some(SessionSearchMatch {
            message_id: "reply".to_owned(),
            block_id: "answer-block".to_owned(),
            excerpt: "Use [BÉTA] in the final forecast.".to_owned(),
        })
    );
    for hidden in [
        "synthetic-only",
        "ignored-only",
        "reasoning-only",
        "rewound-only",
        "summary-only",
    ] {
        assert_eq!(
            transcript_match(&entries, Some("rewound"), &literal(hidden)),
            None
        );
    }
    assert_eq!(
        transcript_match(&entries, None, &literal("summary-only")),
        None
    );
    let text = format!("{}unique phrase{}", "界".repeat(240), "é".repeat(240));
    let excerpt = make_excerpt(&text, text.find("unique phrase").unwrap());
    assert!(excerpt.contains("unique phrase"));
    assert!(excerpt.starts_with('…') && excerpt.ends_with('…'));
    assert!(excerpt.chars().count() <= EXCERPT_LENGTH + 2);
}

#[test]
fn search_paginates_candidate_chats_and_enforces_archive_and_directory_before_reads() {
    let scratch = ellmgate_safe_remove::ScratchDir::new("project-chat-search").unwrap();
    let root = scratch.path().join("project");
    std::fs::create_dir(&root).unwrap();
    let state = AppState {
        client: reqwest::Client::new(),
        storage: crate::storage::Storage::at(scratch.path().join("store")),
    };
    let directory = root.to_string_lossy();
    let workspace = Workspace(directory.to_string());
    let other = scratch.path().join("other");
    let repository = state.storage.repository().unwrap();
    let project = workspace.project();
    assert_eq!(project, "global");

    let insert = |id: &str, title: &str, path: &str, updated: usize, archived: bool| {
        repository.create_session(&project, &json!({
            "id": id, "title": title, "directory": path, "time": {"created": updated, "updated": updated}
        }), SessionOrigin::Local).unwrap();
        if archived {
            let row = repository.session(&project, id).unwrap().unwrap();
            let mut record = row.record;
            record["time"]["archived"] = json!(updated + 1);
            repository
                .replace_session(&project, id, row.rv, &record)
                .unwrap();
        }
    };

    insert("transcript", "Weekly review", &directory, 10, false);
    repository
        .put_message(
            &project,
            &json!({
                "id": "message", "sessionId": "transcript", "role":"user", "time": {"created": 10}
            }),
        )
        .unwrap();
    repository.put_part(&project, &json!({
        "id": "part", "sessionId": "transcript", "messageId": "message", "type": "text", "text": "Approved [TALLY] numbers"
    })).unwrap();
    insert("archived", "[Tally] from last year", &directory, 11, true);
    insert(
        "foreign",
        "[Tally] from another project",
        &other.to_string_lossy(),
        500,
        false,
    );
    for index in 0..SESSIONS_PER_PAGE {
        insert(
            &format!("recent-{index}"),
            "Unrelated",
            &directory,
            50 + index,
            false,
        );
    }

    let matcher = RegexBuilder::new(&regex::escape("[tally]"))
        .case_insensitive(true)
        .build()
        .unwrap();
    let first = search_page(&state, &workspace, Cursor::default(), &matcher, false).unwrap();
    assert!(first.data.is_empty());
    let next = Cursor::decode(first.next_cursor.as_deref()).unwrap();
    let second = search_page(&state, &workspace, next, &matcher, false).unwrap();
    assert_eq!(second.data.len(), 1);
    assert_eq!(second.data[0].session.id, "transcript");
    assert_eq!(
        second.data[0]
            .text_match
            .as_ref()
            .map(|hit| hit.excerpt.as_str()),
        Some("Approved [TALLY] numbers")
    );
    assert!(second.next_cursor.is_none());

    let archived = search_page(&state, &workspace, Cursor::default(), &matcher, true).unwrap();
    assert_eq!(archived.data.len(), 1);
    assert_eq!(archived.data[0].session.id, "archived");
    assert!(archived.data[0].text_match.is_none());
}
