use ellmgate_app_core::question::{QuestionDelivery, QuestionState};
use ellmgate_client::api::approval::{QuestionChoice, QuestionItem, QuestionPrompt};
use ratatui::{Terminal, backend::TestBackend};

use super::*;

fn state() -> QuestionState {
    QuestionState::new(QuestionPrompt {
        id: "q1".into(),
        session_id: "s1".into(),
        root_session_id: None,
        agent: None,
        probe: None,
        harness_check: None,
        harness_check_sub_agent: None,
        tool_call: None,
        items: vec![QuestionItem {
            text: "Which implementation should we choose for this new task?".into(),
            heading: "Implementation".into(),
            choices: (1..=12)
                .map(|index| QuestionChoice {
                    label: format!("Choice {index:02}"),
                    description: "A longer description that wraps in a narrow terminal".into(),
                })
                .collect(),
            allow_multiple: Some(true),
            allow_custom: Some(true),
        }],
    })
}

fn render_question(state: &QuestionState, width: u16, height: u16) -> String {
    let mut terminal = Terminal::new(TestBackend::new(width, height)).expect("terminal");
    terminal
        .draw(|frame| {
            draw_question_modal(frame, frame.area(), state, false, &AppState::new().theme)
        })
        .expect("question draws")
        .buffer
        .content
        .chunks(usize::from(width))
        .map(|row| row.iter().map(|cell| cell.symbol()).collect::<String>())
        .collect::<Vec<_>>()
        .join("\n")
}

#[test]
fn the_narrow_modal_keeps_the_selected_row_and_key_hints_visible() {
    let mut question = state();
    question.select(10);
    question.toggle();
    let text = render_question(&question, 46, 9);
    assert!(text.contains("11. [x] Choice 11"), "{text}");
    assert!(text.contains("Enter send"), "{text}");
    assert!(text.contains("Esc dismiss"), "{text}");
    assert!(!text.contains("Choice 01"), "{text}");
}

#[test]
fn a_typed_response_and_failed_delivery_stay_visible() {
    let mut question = state();
    question.select(12);
    question.enter_custom();
    question.paste_custom("My own answer");
    assert!(render_question(&question, 50, 10).contains("My own answer"));
    assert!(question.commit());
    question.delivery = QuestionDelivery::Failed;
    let text = render_question(&question, 50, 10);
    assert!(text.contains("Could not send"), "{text}");
    assert!(text.contains("Enter retry"), "{text}");
}
