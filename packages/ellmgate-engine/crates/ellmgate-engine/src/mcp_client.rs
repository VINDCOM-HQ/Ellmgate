use std::collections::BTreeMap;
use std::sync::{Arc, OnceLock, RwLock};
use std::time::Duration;

use axum::http::{StatusCode, header};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::AppState;
use crate::clock::{Clock, SystemClock};
use crate::tools::ToolResult;

const DEFAULT_MAX_AGE_SECONDS: u64 = 300;
const STATUS_REFRESH_INTERVAL_MS: u64 = 15_000;
const UNSETTLED_REFRESH_INTERVAL_MS: u64 = 2_000;
const INVENTORY_TIMEOUT_MS: u64 = 15_000;
const DISPATCH_TIMEOUT_MS: u64 = 120_000;

const GATE_ATTESTATION_APPROVED: &str = "approved";
const GATE_ATTESTATION_NOT_REQUIRED: &str = "not_required";
pub(crate) const ERROR_CODE_HEADER: &str = "x-ellmgate-error-code";
const IDEMPOTENCY_KEY_HEADER: &str = "idempotency-key";

pub(crate) const CODE_AUTH_REQUIRED: &str = "mcp_authorization_required";
const CODE_TOOL_DENIED: &str = "mcp_tool_denied";
const CODE_DEFINITION_DRIFT: &str = "mcp_definition_drift";
const CODE_GATE_REQUIRED: &str = "mcp_gate_required";
pub(crate) const CODE_POLICY_STALE: &str = "mcp_policy_stale";
const CODE_TOOL_UNKNOWN: &str = "mcp_tool_unknown";
const CODE_SERVER_UNAVAILABLE: &str = "mcp_server_unavailable";
const CODE_UPSTREAM_ERROR: &str = "mcp_upstream_error";
const CODE_UNAVAILABLE: &str = "mcp_unavailable";

const AUTH_REQUIRED_MESSAGE: &str = "This MCP server needs the user to authorise it before it can be used. Stop and let the user complete the sign-in shown in their client.";
const POLICY_STALE_MESSAGE: &str =
    "MCP is unavailable because the tool policy could not be refreshed. Continue with local tools.";
const UNKNOWN_TOOL_MESSAGE: &str = "This MCP tool is not available.";
const DRIFT_MESSAGE: &str =
    "This MCP tool's definition changed after it was approved, so the approval no longer applies.";
const GATE_REQUIRED_MESSAGE: &str =
    "This MCP tool requires a human approval that was not recorded for this call.";
const DENIED_MESSAGE: &str = "Organisation Policy Denial";
const UNAVAILABLE_MESSAGE: &str = "The MCP gateway could not be reached.";
const UPSTREAM_MESSAGE: &str = "The MCP gateway refused this call.";

mod cache;
mod dispatch;
mod model;
mod routes;
mod wire;

pub use cache::{invalidate, inventory_for, refresh_inventory, refresh_inventory_from, snapshot};
pub use dispatch::{AuthRequirement, DispatchFailure, mcp_dispatch};
pub use model::{Inventory, PendingServer, ServerEntry, Severity, ToolEntry};
pub use routes::{inventory, resources, status};

#[cfg(any(test, feature = "testing"))]
pub mod testing;

#[cfg(test)]
#[path = "mcp_client_tests.rs"]
mod tests;
