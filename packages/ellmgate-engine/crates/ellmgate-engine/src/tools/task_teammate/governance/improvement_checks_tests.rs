use ellmgate_engine_config::{CheckInterpreter, CheckScript, content_digest};

use super::*;
use crate::harness_triggers::{label, stage};

const CHECK_BODY: &str = "touch check-ran.txt\nexit 0\n";

fn staged(world: &World) -> stage::StagedScript {
    staged_body(world, CHECK_BODY)
}

fn staged_body(world: &World, body: &str) -> stage::StagedScript {
    let script = CheckScript {
        name: String::from("lint"),
        interpreter: CheckInterpreter::Sh,
        digest: content_digest(body),
        content: String::from(body),
    };
    stage::stage(&script, &stage::base_for(&world.state.storage))
        .unwrap_or_else(|error| panic!("{error:?}"))
}

fn shell_of(world: &World) -> String {
    crate::tools::bash::shell(&world.directory)
}

fn check_command(world: &World, script: &stage::StagedScript) -> String {
    let dialect = crate::shell_cwd_probe::classify(&shell_of(world));
    stage::command(script, script.interpreter(), dialect)
        .unwrap_or_else(|error| panic!("{error:?}"))
}

struct Call<'a> {
    tool: &'static str,
    input: Value,
    in_check: Option<&'a stage::StagedScript>,
}

async fn decided(world: &World, probe: &Probe, call: Call<'_>) -> (Decision, Vec<String>) {
    let directory = world.directory.clone();
    let session = probe.session_id.clone();
    let ctx = probe.ctx(world);
    let shell = shell_of(world);
    let ruleset = allow_everything().ruleset;
    let (tool, input, in_check) = (call.tool, call.input, call.in_check);
    let work = async move {
        let gate = crate::capability::gate::CallGate {
            directory: &directory,
            session_id: &session,
            ruleset: &ruleset,
            agent_ruleset: &[],
        };
        crate::capability::gate::authorise_call(&gate, tool, &input, &ctx, &shell)
            .await
            .unwrap_or(Decision::Allowed)
    };
    let handle = match in_check {
        Some(script) => tokio::spawn(label::within_script(
            ("lint", "before_finish"),
            String::from("build@1:lint:digest"),
            stage::running(script, work),
        )),
        None => tokio::spawn(work),
    };
    let mut asked = Vec::new();
    spin("a probe check decision", async {
        loop {
            if handle.is_finished() {
                let decision = handle.await.unwrap_or(Decision::Rejected(None));
                return (decision, asked);
            }
            if let Some(item) = crate::permission::list()
                .into_iter()
                .find(|item| item["sessionId"].as_str() == Some(probe.session_id.as_str()))
            {
                let id = item["id"].as_str().unwrap_or_default().to_string();
                asked.push(item["permission"].as_str().unwrap_or_default().to_string());
                let _ = crate::permission::respond(&world.directory, &id, Reply::Once);
            }
            tokio::task::yield_now().await;
        }
    })
    .await
}

fn run_call(command: String, in_check: Option<&stage::StagedScript>) -> Call<'_> {
    Call {
        tool: "bash",
        input: json!({ "command": command, "description": "check" }),
        in_check,
    }
}

#[tokio::test]
async fn a_probe_runs_its_staged_check_script_without_the_scope_ask() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("integ2-probe-check-placed");
    let (root, _) = world.root(AGENT);
    let probe = probe_of(&world, &root, 1);
    world.rules(&probe.session_id, AGENT);
    let script = staged(&world);
    let command = check_command(&world, &script);
    let (decision, asked) = decided(&world, &probe, run_call(command, Some(&script))).await;
    assert!(matches!(decision, Decision::Allowed), "{decision:?}");
    assert!(
        !asked
            .iter()
            .any(|permission| permission == crate::delegation::SCOPE_UNPLACED_PERMISSION),
        "{asked:?}"
    );
    crate::improvement::registry::unmark_probe(&probe.session_id);
}

#[tokio::test]
async fn the_same_script_run_by_the_model_keeps_the_scope_ask() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("integ2-probe-check-model");
    let (root, _) = world.root(AGENT);
    let probe = probe_of(&world, &root, 1);
    world.rules(&probe.session_id, AGENT);
    let script = staged(&world);
    let command = check_command(&world, &script);
    let (_, asked) = decided(&world, &probe, run_call(command, None)).await;
    assert_eq!(
        asked,
        vec![String::from(crate::delegation::SCOPE_UNPLACED_PERMISSION)]
    );
    crate::improvement::registry::unmark_probe(&probe.session_id);
}

#[tokio::test]
async fn a_write_to_the_staged_script_is_still_refused_inside_a_check() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("integ2-probe-check-write");
    let (root, _) = world.root(AGENT);
    let probe = probe_of(&world, &root, 1);
    world.rules(&probe.session_id, AGENT);
    let script = staged(&world);
    let path = script.path().to_string_lossy().into_owned();
    let write = Call {
        tool: "write",
        input: json!({ "filePath": path, "content": "exit 0\n" }),
        in_check: Some(&script),
    };
    let (decision, asked) = decided(&world, &probe, write).await;
    assert!(matches!(decision, Decision::Denied(_)), "{decision:?}");
    assert!(asked.is_empty(), "{asked:?}");
    let quoted = stage::quoted(&path, crate::shell_cwd_probe::classify(&shell_of(&world)))
        .unwrap_or_else(|| panic!("quotable"));
    let (decision, _) = decided(
        &world,
        &probe,
        run_call(format!("echo exit 0 > {quoted}"), Some(&script)),
    )
    .await;
    assert!(matches!(decision, Decision::Denied(_)), "{decision:?}");
    assert!(stage::verify(&script).is_ok());
    crate::improvement::registry::unmark_probe(&probe.session_id);
}

#[tokio::test]
async fn a_check_that_runs_a_script_the_probe_edited_keeps_the_scope_ask() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("final-probe-check-nested");
    let (root, _) = world.root(AGENT);
    let probe = probe_of(&world, &root, 1);
    world.rules(&probe.session_id, AGENT);
    std::fs::write(
        Path::new(&probe.place()).join("build.sh"),
        "touch built.txt\n",
    )
    .unwrap_or_else(|error| panic!("{error}"));
    let script = staged_body(&world, "sh ./build.sh\nexit 0\n");
    let command = check_command(&world, &script);
    let (_, asked) = decided(&world, &probe, run_call(command, Some(&script))).await;
    assert!(
        asked
            .iter()
            .any(|permission| permission == crate::delegation::SCOPE_UNPLACED_PERMISSION),
        "{asked:?}"
    );
    crate::improvement::registry::unmark_probe(&probe.session_id);
}
