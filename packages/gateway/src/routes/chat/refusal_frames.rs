use crate::routes::sse_frame::Event;

use super::WireMode;
use crate::routes::compat;

pub(crate) fn account_suspended_sse_events(
    wire_mode: WireMode,
    responses_meta: &compat::ResponsesSseMeta,
) -> Vec<Event> {
    let code = crate::quota::ACCOUNT_SUSPENDED_CODE;
    let message = crate::quota::ACCOUNT_SUSPENDED_MESSAGE;
    match wire_mode {
        WireMode::Native => super::streaming::turn_sse(&super::streaming::TurnEvent::Error(
            super::streaming::TurnFailed::of(super::streaming::TurnFailureCode::AccountSuspended),
        ))
        .into_iter()
        .collect(),
        WireMode::OpenAi => vec![compat::openai_stream_error(
            &crate::quota::account_suspended_body(),
        )],
        WireMode::Responses => vec![
            compat::responses_sse_error(responses_meta, code, message),
            compat::responses_sse_failed(responses_meta, code, message),
        ],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meta() -> compat::ResponsesSseMeta {
        compat::ResponsesSseMeta::new(
            uuid::Uuid::now_v7(),
            uuid::Uuid::now_v7(),
            "gpt-5".into(),
            std::sync::Arc::default(),
        )
    }

    #[test]
    fn every_wire_carries_the_account_suspended_code_and_message() {
        for (mode, expected) in [
            (WireMode::Native, 1),
            (WireMode::OpenAi, 1),
            (WireMode::Responses, 2),
        ] {
            let events = account_suspended_sse_events(mode, &meta());
            assert_eq!(events.len(), expected, "{mode:?}");
            for event in &events {
                let wire = format!("{event:?}");
                assert!(wire.contains("account_suspended"), "{mode:?}: {wire}");
                assert!(
                    wire.contains("Your account has been suspended by your organisation."),
                    "{mode:?}: {wire}"
                );
            }
        }
    }

    #[test]
    fn the_openai_frame_uses_the_contract_error_envelope() {
        let events = account_suspended_sse_events(WireMode::OpenAi, &meta());
        let wire = format!("{:?}", events[0]);
        assert!(wire.contains("permission_error"), "{wire}");
        assert!(wire.contains("\\\"error\\\":{"), "{wire}");
    }
}
