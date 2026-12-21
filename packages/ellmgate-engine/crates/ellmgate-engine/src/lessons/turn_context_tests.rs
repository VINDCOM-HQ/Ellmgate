use super::*;

fn context(session: &str) -> TurnContext {
    TurnContext {
        session_id: session.to_string(),
        query: format!("task for {session}"),
    }
}

#[tokio::test(flavor = "current_thread")]
async fn turns_polled_in_one_task_each_get_their_own_context() {
    hand_over(context("sn_probe_one"));
    hand_over(context("sn_probe_two"));
    assert_eq!(take("sn_probe_one"), Some(context("sn_probe_one")));
    assert_eq!(take("sn_probe_two"), Some(context("sn_probe_two")));
    assert_eq!(take("sn_probe_one"), None);
}

#[test]
fn a_context_is_found_by_its_session_outside_a_task_too() {
    hand_over(context("sn_plain"));
    assert_eq!(take("sn_other_plain"), None);
    assert_eq!(take("sn_plain"), Some(context("sn_plain")));
}
