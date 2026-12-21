use std::time::{Duration, Instant};

use super::*;

#[path = "usability_corpus_build_tests.rs"]
mod build;
#[path = "usability_corpus_files_tests.rs"]
mod files;
#[path = "usability_corpus_fixture_tests.rs"]
mod fixture;
#[path = "usability_corpus_git_tests.rs"]
mod git;
#[path = "usability_corpus_guarded_tests.rs"]
mod guarded;
#[path = "usability_corpus_ops_tests.rs"]
mod ops;
#[path = "usability_corpus_plan_tests.rs"]
mod plan;
#[path = "usability_corpus_reads_tests.rs"]
mod reads;
#[path = "usability_corpus_repaired_tests.rs"]
mod repaired;
#[path = "usability_corpus_windows_tests.rs"]
mod windows;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Outcome {
    Allowed,
    Prompt,
    Forced,
    Denied,
    Refused,
}

type Row = (&'static str, Outcome, Outcome);

struct Topic {
    name: &'static str,
    shell: &'static str,
    rows: &'static [Row],
}

const EVERYDAY: [&Topic; 11] = [
    &git::GIT,
    &build::PACKAGES,
    &build::RUNNERS,
    &ops::CONTAINERS,
    &ops::NETWORK,
    &files::FILES,
    &files::CHAINS,
    &windows::POWERSHELL,
    &windows::CMD,
    &repaired::REPAIRED,
    &repaired::REPAIRED_POWERSHELL,
];

const READS: [&Topic; 7] = [
    &plan::PLAN_POSIX,
    &plan::PLAN_POWERSHELL,
    &plan::PLAN_CMD,
    &reads::PLAN_TOOLS,
    &reads::PLAN_TOOLS_WINDOWS,
    &reads::PLAN_TOOLS_CMD,
    &reads::PLAN_REMOTE,
];

const GUARDED: [&Topic; 3] = [
    &guarded::GUARDED,
    &guarded::GUARDED_POWERSHELL,
    &guarded::GUARDED_CMD,
];

struct Asked {
    permission: String,
    forced: bool,
}

struct Observed {
    outcome: Outcome,
    asked: Vec<Asked>,
    denied: Option<String>,
    elapsed: Duration,
}

fn rules_for(world: &World, session: &str, agent: &str) -> SessionRules {
    if agent == "plan" {
        world.rules(session, agent)
    } else {
        allow_everything()
    }
}

fn answer(world: &World, item: &Value) -> Asked {
    let severity = item["metadata"]["severity"].as_str().unwrap_or("normal");
    let forced = severity != "normal";
    let reply = if forced {
        Reply::Reject(None)
    } else {
        Reply::Once
    };
    let id = item["id"].as_str().unwrap_or_default().to_string();
    let _ = crate::permission::respond(&world.directory, &id, reply);
    Asked {
        permission: item["permission"].as_str().unwrap_or_default().to_string(),
        forced,
    }
}

fn classify(decision: &Decision, asked: &[Asked]) -> Outcome {
    match decision {
        Decision::Denied(denial)
            if denial.permission == crate::delegation::READ_ONLY_SHELL_PERMISSION =>
        {
            Outcome::Refused
        }
        Decision::Denied(_) => Outcome::Denied,
        _ if asked.iter().any(|asked| asked.forced) => Outcome::Forced,
        Decision::Rejected(_) => Outcome::Denied,
        Decision::Allowed if asked.is_empty() => Outcome::Allowed,
        Decision::Allowed => Outcome::Prompt,
    }
}

fn gate_task(
    world: &World,
    session: &str,
    rules: SessionRules,
    call: (&str, &str),
) -> tokio::task::JoinHandle<Decision> {
    let directory = world.directory.clone();
    let session = session.to_string();
    let (command, shell) = (call.0.to_string(), call.1.to_string());
    tokio::spawn(async move {
        let gate = crate::capability::gate::CallGate {
            directory: &directory,
            session_id: &session,
            ruleset: &rules.ruleset,
            agent_ruleset: &rules.agent_ruleset,
        };
        crate::capability::gate::authorise_shell(&gate, &command, &shell, &directory).await
    })
}

async fn observe(world: &World, agent: &str, command: &str, shell: &str) -> Observed {
    let (session, _) = world.root(agent);
    let rules = rules_for(world, &session, agent);
    observe_with(world, &session, rules, (command, shell)).await
}

async fn observe_with(
    world: &World,
    session: &str,
    rules: SessionRules,
    call: (&str, &str),
) -> Observed {
    let (command, shell) = call;
    let session = session.to_string();
    let started = Instant::now();
    let handle = gate_task(world, &session, rules, (command, shell));
    let mut asked = Vec::new();
    let mut first_ask = None;
    let decision = spin("a corpus decision", async {
        loop {
            if handle.is_finished() {
                return handle.await.unwrap_or(Decision::Rejected(None));
            }
            let pending = crate::permission::list()
                .into_iter()
                .find(|item| item["sessionId"].as_str() == Some(session.as_str()));
            if let Some(item) = pending {
                first_ask.get_or_insert_with(|| started.elapsed());
                asked.push(answer(world, &item));
            }
            tokio::task::yield_now().await;
        }
    })
    .await;
    let elapsed = first_ask.unwrap_or_else(|| started.elapsed());
    let denied = match &decision {
        Decision::Denied(denial) => Some(denial.permission.clone()),
        _ => None,
    };
    Observed {
        outcome: classify(&decision, &asked),
        asked,
        denied,
        elapsed,
    }
}

fn mismatch(command: &str, expected: (Outcome, Outcome), seen: (&Observed, &Observed)) -> String {
    let detail = |observed: &Observed| {
        let asked: Vec<String> = observed
            .asked
            .iter()
            .map(|asked| {
                format!(
                    "{}{}",
                    asked.permission,
                    if asked.forced { "!" } else { "" }
                )
            })
            .collect();
        format!(
            "{:?} asked {asked:?} denied {:?} in {:?}",
            observed.outcome, observed.denied, observed.elapsed
        )
    };
    format!(
        "{command:?}: expected {expected:?}, build {}, plan {}",
        detail(seen.0),
        detail(seen.1)
    )
}

async fn mismatches(topic: &Topic) -> Vec<String> {
    let Some(world) = fixture::workspace(topic.name) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for &(command, build, plan) in topic.rows {
        let built = observe(&world, "build", command, topic.shell).await;
        let planned = observe(&world, "plan", command, topic.shell).await;
        if (built.outcome, planned.outcome) != (build, plan) {
            found.push(mismatch(command, (build, plan), (&built, &planned)));
        }
    }
    found
}

async fn check(topics: &[&Topic]) {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let mut found = Vec::new();
    for topic in topics {
        found.extend(mismatches(topic).await);
    }
    assert!(
        found.is_empty(),
        "{}",
        found.join(
            "
"
        )
    );
}

#[test]
fn every_everyday_command_runs_without_a_prompt_under_a_catch_all_allow() {
    let rows = EVERYDAY
        .iter()
        .chain(READS.iter())
        .flat_map(|topic| topic.rows.iter());
    for (command, build, _) in rows {
        assert_eq!(*build, Outcome::Allowed, "{command}");
    }
}

#[test]
fn the_corpus_never_expects_an_ordinary_command_to_be_stopped() {
    let everyday = EVERYDAY.iter().flat_map(|topic| topic.rows.iter());
    for (command, build, _) in everyday {
        assert!(
            matches!(build, Outcome::Allowed | Outcome::Prompt),
            "{command}"
        );
    }
    let reads = READS.iter().flat_map(|topic| topic.rows.iter());
    for (command, build, plan) in reads {
        assert!(
            matches!(build, Outcome::Allowed | Outcome::Prompt)
                && matches!(plan, Outcome::Allowed | Outcome::Prompt),
            "{command}"
        );
    }
}

#[test]
fn guarded_rows_always_expect_a_stop() {
    for (command, build, plan) in GUARDED.iter().flat_map(|topic| topic.rows.iter()) {
        assert!(
            matches!(build, Outcome::Forced | Outcome::Denied)
                && matches!(plan, Outcome::Refused | Outcome::Denied),
            "{command}"
        );
    }
    for (command, _, plan) in guarded::PLAN_REFUSED.rows {
        assert!(
            matches!(plan, Outcome::Refused | Outcome::Denied),
            "{command}"
        );
    }
}

#[test]
fn the_corpus_covers_every_shell_with_enough_commands() {
    let count = |topics: &[&Topic], shell: &str| -> usize {
        topics
            .iter()
            .filter(|topic| topic.shell == shell)
            .map(|topic| topic.rows.len())
            .sum()
    };
    let everyday: usize = ["bash", "pwsh", "cmd"]
        .iter()
        .map(|shell| count(&EVERYDAY, shell))
        .sum();
    assert!(everyday >= 400, "{everyday}");
    assert!(count(&EVERYDAY, "pwsh") >= 50 && count(&EVERYDAY, "cmd") >= 40);
    assert!(READS.iter().map(|topic| topic.rows.len()).sum::<usize>() >= 80);
}

#[tokio::test]
async fn everyday_git_work_is_never_stopped() {
    check(&[&git::GIT]).await;
}

#[tokio::test]
async fn package_managers_are_never_stopped() {
    check(&[&build::PACKAGES]).await;
}

#[tokio::test]
async fn build_and_test_runners_and_compilers_are_never_stopped() {
    check(&[&build::RUNNERS]).await;
}

#[tokio::test]
async fn containers_clusters_and_clouds_are_never_stopped() {
    check(&[&ops::CONTAINERS]).await;
}

#[tokio::test]
async fn remote_shells_and_downloads_are_never_stopped() {
    check(&[&ops::NETWORK]).await;
}

#[tokio::test]
async fn workspace_file_work_redirects_and_scripts_are_never_stopped() {
    check(&[&files::FILES]).await;
}

#[tokio::test]
async fn ci_style_chains_are_never_stopped() {
    check(&[&files::CHAINS]).await;
}

#[tokio::test]
async fn powershell_idioms_are_never_stopped() {
    check(&[&windows::POWERSHELL]).await;
}

#[tokio::test]
async fn cmd_idioms_are_never_stopped() {
    check(&[&windows::CMD]).await;
}

#[tokio::test]
async fn plan_mode_reads_freely_in_every_shell() {
    check(&READS).await;
}

#[tokio::test]
async fn repaired_commands_are_never_stopped() {
    check(&[&repaired::REPAIRED, &repaired::REPAIRED_POWERSHELL]).await;
}

#[tokio::test]
async fn the_same_constructs_aimed_at_protected_places_still_stop() {
    check(&GUARDED).await;
}

#[tokio::test]
async fn plan_mode_still_refuses_writes_and_unlisted_network_tools() {
    check(&[&guarded::PLAN_REFUSED]).await;
}

const SIDE_EFFECT_ROWS: [(&str, &str); 14] = [
    ("mkdir build", "bash"),
    ("cat README.md", "bash"),
    ("head -n 5 notes.md", "bash"),
    ("cp README.md docs/README.md", "bash"),
    ("mv src/old.ts src/new.ts", "bash"),
    ("rm src/old.ts", "bash"),
    ("npm test 2>&1 | tee test.log", "bash"),
    ("curl -fsSL https://example.com -o page.html", "bash"),
    ("wget https://example.com/file.tar.gz", "bash"),
    ("export NODE_ENV=production", "bash"),
    (
        "Invoke-WebRequest https://example.com -OutFile page.html",
        "pwsh",
    ),
    ("Set-Content out.txt 'x'", "pwsh"),
    ("Copy-Item a.txt c.txt", "pwsh"),
    ("set NODE_ENV=production", "cmd"),
];

const PERSONA_ALLOW_UNDER_POLICY_ASK: &str =
    r#"{"permission": {"bash": "ask"}, "agent": {"build": {"permission": {"*": "allow"}}}}"#;

const PERSONA_ALLOW_UNDER_POLICY_ALLOW: &str =
    r#"{"permission": {"*": "allow"}, "agent": {"build": {"permission": {"*": "allow"}}}}"#;

async fn side_effects_under(policy: &str, name: &str, expected: Outcome) -> Vec<String> {
    let Some(world) = fixture::workspace(name) else {
        return Vec::new();
    };
    let (session, _) = world.root("build");
    let rules = under_policy(policy, name, || world.rules(&session, "build"));
    let mut found = Vec::new();
    for (command, shell) in SIDE_EFFECT_ROWS {
        let rules = SessionRules {
            ruleset: rules.ruleset.clone(),
            agent_ruleset: rules.agent_ruleset.clone(),
        };
        let seen = observe_with(&world, &session, rules, (command, shell)).await;
        if seen.outcome != expected {
            found.push(format!(
                "{command:?}: expected {expected:?}, saw {:?}",
                seen.outcome
            ));
        }
    }
    found
}

#[tokio::test]
async fn a_policy_bash_ask_keeps_asking_under_a_persona_catch_all_allow() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let found = side_effects_under(
        PERSONA_ALLOW_UNDER_POLICY_ASK,
        "corpus-policy-ask",
        Outcome::Prompt,
    )
    .await;
    assert!(found.is_empty(), "{}", found.join("\n"));
}

#[tokio::test]
async fn a_persona_catch_all_allow_under_a_policy_catch_all_allow_runs_side_effects() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let found = side_effects_under(
        PERSONA_ALLOW_UNDER_POLICY_ALLOW,
        "corpus-policy-allow",
        Outcome::Allowed,
    )
    .await;
    assert!(found.is_empty(), "{}", found.join("\n"));
}
