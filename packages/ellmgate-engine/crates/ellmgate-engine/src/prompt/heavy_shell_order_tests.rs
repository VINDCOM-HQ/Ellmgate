use super::*;
use crate::resources::heavy_shell::machine_gate;
use crate::tools::governed_shell_heavy_tests::{HEAVY, HEAVY_TESTS, never, one_heavy_place};

fn context() -> ToolContext {
    let folder = std::env::temp_dir().to_string_lossy().into_owned();
    ToolContext {
        session_id: String::new(),
        message_id: String::new(),
        worktree: folder.clone(),
        cwd: folder.clone(),
        directory: folder,
    }
}

async fn pending_for(session_id: &str) -> Option<String> {
    for _ in 0..2_000 {
        if let Some(id) = crate::permission::list()
            .into_iter()
            .find(|item| item.get("sessionId").and_then(Value::as_str) == Some(session_id))
            .and_then(|item| item.get("id").and_then(Value::as_str).map(String::from))
        {
            return Some(id);
        }
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    None
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_person_is_asked_about_a_heavy_command_while_every_heavy_place_is_taken() {
    let _serial = HEAVY_TESTS.lock().await;
    let _probe = one_heavy_place();
    let held = machine_gate().acquire(&|| 1, &never);
    let directory = format!("/heavy-ask-first-{}", crate::id_mint::scratch_token());
    let session_id = "session-heavy-ask-first";
    let ruleset = vec![json!({ "permission": "bash", "action": "ask", "pattern": "*" })];
    let dispatched = tokio::spawn({
        let directory = directory.clone();
        async move {
            dispatch_bash_tool(
                &directory,
                session_id,
                &json!({ "command": HEAVY }),
                &ruleset,
                &[],
                context(),
            )
            .await
        }
    });
    let asked = pending_for(session_id).await;
    let request = asked.unwrap_or_else(|| panic!("the ask waits for no heavy place"));
    assert!(held.is_some(), "the heavy place is still taken");
    let answered =
        crate::permission::respond(&directory, &request, crate::permission::Reply::Reject(None));
    assert!(answered.is_ok());
    drop(held);
    let (result, halt) = dispatched.await.unwrap_or_else(|error| panic!("{error}"));
    assert!(result.is_err());
    assert!(halt);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_denied_heavy_command_is_refused_while_every_heavy_place_is_taken() {
    let _serial = HEAVY_TESTS.lock().await;
    let _probe = one_heavy_place();
    let held = machine_gate().acquire(&|| 1, &never);
    let directory = format!("/heavy-deny-first-{}", crate::id_mint::scratch_token());
    let ruleset = vec![json!({ "permission": "bash", "action": "deny", "pattern": "make *" })];
    let refused = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        dispatch_bash_tool(
            &directory,
            "session-heavy-deny-first",
            &json!({ "command": HEAVY }),
            &ruleset,
            &[],
            context(),
        ),
    )
    .await;
    drop(held);
    let (result, _) = refused.unwrap_or_else(|_| panic!("the denial waits for no heavy place"));
    assert!(result.is_err());
}
