use std::sync::Arc;

use crate::admin::{AdminClient, MAX_POLICY_PROMPT_UTF16_UNITS};
use crate::auth_context::AuthContext;
use crate::error::{ForbiddenReason, GatewayError, Result};
use crate::utf16_limits::utf16_len;

const SEPARATOR: &str = "\n";

pub(crate) fn policy_batches(inputs: &[String], limit: usize) -> Result<Vec<String>> {
    let separator_units = utf16_len(SEPARATOR);
    let mut batches = Vec::new();
    let mut current = String::new();
    let mut current_units = 0_usize;
    for input in inputs.iter().filter(|input| !input.is_empty()) {
        let units = utf16_len(input);
        if units > limit {
            return Err(GatewayError::PromptTooLargeForPolicy);
        }
        let joined_units = current_units
            .saturating_add(separator_units)
            .saturating_add(units);
        if current.is_empty() {
            current.push_str(input);
            current_units = units;
        } else if joined_units > limit {
            batches.push(std::mem::replace(&mut current, input.clone()));
            current_units = units;
        } else {
            current.push_str(SEPARATOR);
            current.push_str(input);
            current_units = joined_units;
        }
    }
    if !current.is_empty() {
        batches.push(current);
    }
    Ok(batches)
}

pub(crate) async fn enforce_content_policy(
    admin: &Arc<dyn AdminClient>,
    authed: &AuthContext,
    inputs: &[String],
) -> Result<()> {
    for batch in policy_batches(inputs, MAX_POLICY_PROMPT_UTF16_UNITS)? {
        let decision = admin.evaluate_policy(authed, &batch).await?;
        if !decision.allow {
            return Err(GatewayError::Forbidden(ForbiddenReason::ContentPolicy));
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "embeddings_policy_tests.rs"]
mod tests;
