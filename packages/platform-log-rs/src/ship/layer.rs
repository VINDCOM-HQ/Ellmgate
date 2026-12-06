use std::fmt;

use serde_json::Value;
use tracing::field::{Field, Visit};
use tracing::{Event, Subscriber};
use tracing_subscriber::layer::Context;
use tracing_subscriber::Layer;

use super::record::{build_record, now_rfc3339, RawEvent};
use super::LogShipper;

const IGNORED_TARGET_PREFIXES: [&str; 7] = [
    "hyper",
    "reqwest",
    "h2",
    "rustls",
    "tower",
    "tokio",
    "ellmgate_platform_log",
];

pub fn target_ignored(target: &str) -> bool {
    IGNORED_TARGET_PREFIXES.iter().any(|prefix| {
        target == *prefix
            || target
                .strip_prefix(prefix)
                .is_some_and(|rest| rest.starts_with("::") || rest.starts_with('_'))
    })
}

pub struct ShipLayer {
    shipper: LogShipper,
}

impl ShipLayer {
    pub fn new(shipper: LogShipper) -> Self {
        Self { shipper }
    }
}

#[derive(Default)]
struct FieldCollector {
    event: RawEvent,
}

impl FieldCollector {
    fn insert(&mut self, field: &Field, value: Value) {
        if field.name() == "message" {
            self.event.message = Some(match value {
                Value::String(text) => text,
                other => other.to_string(),
            });
            return;
        }
        self.event.fields.push((field.name().to_string(), value));
    }
}

impl Visit for FieldCollector {
    fn record_str(&mut self, field: &Field, value: &str) {
        self.insert(field, Value::String(value.to_string()));
    }

    fn record_bool(&mut self, field: &Field, value: bool) {
        self.insert(field, Value::Bool(value));
    }

    fn record_i64(&mut self, field: &Field, value: i64) {
        self.insert(field, Value::from(value));
    }

    fn record_u64(&mut self, field: &Field, value: u64) {
        self.insert(field, Value::from(value));
    }

    fn record_f64(&mut self, field: &Field, value: f64) {
        self.insert(field, Value::from(value));
    }

    fn record_error(&mut self, field: &Field, value: &(dyn std::error::Error + 'static)) {
        self.insert(field, Value::String(value.to_string()));
    }

    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        self.insert(field, Value::String(format!("{value:?}")));
    }
}

impl<S: Subscriber> Layer<S> for ShipLayer {
    fn on_event(&self, event: &Event<'_>, _ctx: Context<'_, S>) {
        if !self.shipper.is_enabled() {
            return;
        }
        let metadata = event.metadata();
        if *metadata.level() > self.shipper.inner.options.min_level {
            return;
        }
        if target_ignored(metadata.target()) {
            return;
        }
        let Some(service) = self.shipper.service() else {
            return;
        };
        let mut collector = FieldCollector::default();
        event.record(&mut collector);
        let record = build_record(
            &service,
            metadata.level(),
            metadata.target(),
            collector.event,
            now_rfc3339(),
        );
        self.shipper.enqueue(record);
    }
}

#[cfg(test)]
#[path = "layer_tests.rs"]
mod tests;
