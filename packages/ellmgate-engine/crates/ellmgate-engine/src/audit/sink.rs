use super::routing::Forward;
use crate::audit_sink_seam::AuditSinkHooks;

pub(crate) fn forward_into(hooks: &dyn AuditSinkHooks, item: &Forward) {
    hooks.record(&item.as_record());
}

pub(crate) fn forward_record(item: &Forward) {
    forward_into(crate::audit_sink_seam::hooks(), item);
}

#[cfg(test)]
#[path = "sink_tests.rs"]
mod tests;
