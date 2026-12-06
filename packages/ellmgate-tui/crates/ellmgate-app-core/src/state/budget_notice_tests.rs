use super::*;
use ellmgate_engine_api::Timestamp;

fn warned(
    scope: BudgetWarningScope,
    period: BudgetWarningPeriod,
    limit: BudgetWarningLimit,
) -> SessionBudgetWarnedEvent {
    SessionBudgetWarnedEvent {
        session_id: String::from("sn_1"),
        scope,
        period,
        limit,
        period_start: Timestamp::from_millis(1_793_491_200_000),
    }
}

#[test]
fn the_notice_names_who_the_budget_belongs_to_its_period_and_its_limit() {
    assert_eq!(
        budget_notice(&warned(
            BudgetWarningScope::Department,
            BudgetWarningPeriod::Monthly,
            BudgetWarningLimit::Cost
        )),
        "Your department's monthly cost budget has been reached. Requests continue, but an admin has been alerted."
    );
    assert_eq!(
        budget_notice(&warned(
            BudgetWarningScope::Tenant,
            BudgetWarningPeriod::Daily,
            BudgetWarningLimit::Tokens
        )),
        "Your organisation's daily token budget has been reached. Requests continue, but an admin has been alerted."
    );
    assert_eq!(
        budget_notice(&warned(
            BudgetWarningScope::User,
            BudgetWarningPeriod::Monthly,
            BudgetWarningLimit::Requests
        )),
        "Your monthly request budget has been reached. Requests continue, but an admin has been alerted."
    );
    assert_eq!(
        budget_notice(&warned(
            BudgetWarningScope::IntegrationKey,
            BudgetWarningPeriod::Daily,
            BudgetWarningLimit::Cost
        )),
        "This integration key's daily cost budget has been reached. Requests continue, but an admin has been alerted."
    );
}

#[test]
fn no_notice_uses_an_em_or_en_dash() {
    for scope in [
        BudgetWarningScope::Tenant,
        BudgetWarningScope::IntegrationKey,
        BudgetWarningScope::User,
        BudgetWarningScope::Role,
        BudgetWarningScope::Department,
    ] {
        let text = budget_notice(&warned(
            scope,
            BudgetWarningPeriod::Daily,
            BudgetWarningLimit::Cost,
        ));
        assert!(
            !text.contains('\u{2013}') && !text.contains('\u{2014}'),
            "{text}"
        );
    }
}

#[test]
fn the_notice_shows_once_per_budget_and_period() {
    let mut app = AppState::new();
    let first = warned(
        BudgetWarningScope::Role,
        BudgetWarningPeriod::Monthly,
        BudgetWarningLimit::Tokens,
    );
    app.show_budget_notice(&first);
    assert!(
        app.toast
            .as_ref()
            .is_some_and(|toast| toast.text.starts_with("Your role's monthly token budget"))
    );
    app.toast = None;
    app.show_budget_notice(&first);
    assert!(app.toast.is_none());
    let next_period = SessionBudgetWarnedEvent {
        period_start: Timestamp::from_millis(1_796_083_200_000),
        ..first
    };
    app.show_budget_notice(&next_period);
    assert!(app.toast.is_some());
    assert_eq!(app.unread_notifications(), 2);
}
