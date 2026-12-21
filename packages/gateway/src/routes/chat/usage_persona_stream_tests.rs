use super::usage_idempotency_stream_tests::harness;
use super::*;
use crate::scripted_provider::{Script, ScriptedProvider, done, tool_call, usage};
use crate::web::test_admin::CountingAdmin;

fn recorded(counting: &CountingAdmin) -> Vec<crate::admin::UsageRecord> {
    counting
        .usage
        .lock()
        .map(|usage| usage.clone())
        .unwrap_or_default()
}

fn personas(records: &[crate::admin::UsageRecord]) -> Vec<Option<&str>> {
    records
        .iter()
        .map(|record| record.persona_name.as_deref())
        .collect()
}

async fn run_turn(
    persona: Option<&str>,
    scripts: Vec<Script>,
) -> std::result::Result<Vec<crate::admin::UsageRecord>, GatewayError> {
    let steps = scripts.len();
    let provider = Arc::new(ScriptedProvider::with_scripts(scripts));
    let h = harness(
        vec![("openai", provider)],
        Arc::new(crate::advisor::NoOpAdvisor),
        false,
        WireMode::Native,
    );
    let mut params = h.params.clone();
    params.usage_persona = persona.map(str::to_string);
    for _ in 0..steps {
        start_step_stream(params.clone(), None, true).await?;
    }
    Ok(recorded(&h.counting))
}

#[tokio::test]
async fn every_record_of_a_turn_carries_the_persona_the_turn_was_sent_with()
-> std::result::Result<(), GatewayError> {
    let records = run_turn(
        Some("code-review"),
        vec![
            vec![
                tool_call("call_1", "read"),
                usage(40, 4),
                done("tool_calls"),
            ],
            vec![usage(50, 5), done("stop")],
        ],
    )
    .await?;
    assert_eq!(personas(&records), vec![Some("code-review"); 2]);
    Ok(())
}

#[tokio::test]
async fn a_turn_without_a_persona_records_none() -> std::result::Result<(), GatewayError> {
    let records = run_turn(None, vec![vec![usage(20, 2), done("stop")]]).await?;
    assert_eq!(personas(&records), vec![None]);
    Ok(())
}

#[tokio::test]
async fn an_estimated_record_keeps_the_persona() -> std::result::Result<(), GatewayError> {
    let records = run_turn(
        Some("build"),
        vec![vec![Ok(ChatEvent::Delta("partial".into())), done("stop")]],
    )
    .await?;
    assert_eq!(records.len(), 1);
    assert_eq!(
        records[0].measurement_source,
        crate::admin::UsageMeasurement::Estimated
    );
    assert_eq!(records[0].persona_name.as_deref(), Some("build"));
    Ok(())
}
