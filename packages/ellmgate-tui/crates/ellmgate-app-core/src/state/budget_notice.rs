use ellmgate_engine_api::event_data::{
    BudgetWarningLimit, BudgetWarningPeriod, BudgetWarningScope, SessionBudgetWarnedEvent,
};

use super::AppState;

const FOLLOW_UP: &str = "Requests continue, but an admin has been alerted.";

fn owner(scope: BudgetWarningScope) -> &'static str {
    match scope {
        BudgetWarningScope::Tenant => "Your organisation's",
        BudgetWarningScope::IntegrationKey => "This integration key's",
        BudgetWarningScope::User => "Your",
        BudgetWarningScope::Role => "Your role's",
        BudgetWarningScope::Department => "Your department's",
    }
}

fn period(period: BudgetWarningPeriod) -> &'static str {
    match period {
        BudgetWarningPeriod::Daily => "daily",
        BudgetWarningPeriod::Monthly => "monthly",
    }
}

fn limit(limit: BudgetWarningLimit) -> &'static str {
    match limit {
        BudgetWarningLimit::Requests => "request",
        BudgetWarningLimit::Tokens => "token",
        BudgetWarningLimit::Cost => "cost",
    }
}

pub(super) fn budget_notice(event: &SessionBudgetWarnedEvent) -> String {
    format!(
        "{} {} {} budget has been reached. {FOLLOW_UP}",
        owner(event.scope),
        period(event.period),
        limit(event.limit)
    )
}

pub(super) fn budget_notice_key(event: &SessionBudgetWarnedEvent) -> String {
    format!(
        "budget:{}:{}:{}:{}",
        owner(event.scope),
        period(event.period),
        limit(event.limit),
        event.period_start.as_millis()
    )
}

impl AppState {
    pub(super) fn show_budget_notice(&mut self, event: &SessionBudgetWarnedEvent) {
        if !self.notified_ids.insert(budget_notice_key(event)) {
            return;
        }
        let text = budget_notice(event);
        self.notify(text.clone());
        self.toast(text);
    }
}

#[cfg(test)]
#[path = "budget_notice_tests.rs"]
mod tests;
