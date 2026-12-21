import { describe, expect, it } from "bun:test"
import { TURN_PROTOCOL_MESSAGE, nativeGatewayFrameToDelta } from "./parse-native-gateway-sse"
import { COMPACTED_NOTICE, CONTEXT_OVERFLOW_MESSAGE } from "./context-governance"
import { ACCOUNT_SUSPENDED_MESSAGE } from "./account-suspended"
import { GATEWAY_FAILURE_MESSAGES, TURN_FAILED_MESSAGE } from "./gateway-failure"

const frame = (event: string, data: unknown) => nativeGatewayFrameToDelta({ event, data: JSON.stringify(data) })

describe("nativeGatewayFrameToDelta", () => {
  it("maps tool_start and tool_end lifecycle events", () => {
    expect(frame("turn.tool.started", { id: "call_1", toolName: "web_search" })).toEqual({
      type: "tool_start",
      id: "call_1",
      toolName: "web_search",
    })
    expect(frame("turn.tool.finished", { id: "call_1", toolName: "web_search", status: "done" })).toEqual({
      type: "tool_end",
      id: "call_1",
      toolName: "web_search",
      status: "done",
    })
  })

  it("refuses frames outside the turn contract instead of dropping them", () => {
    expect(frame("turn.tool.started", { id: "call_1" })).toEqual({ type: "error", message: TURN_PROTOCOL_MESSAGE })
    expect(frame("turn.tool.finished", { id: "call_1", toolName: "x", status: "finished" })).toEqual({
      type: "error",
      message: TURN_PROTOCOL_MESSAGE,
    })
    expect(frame("message", { content: "hi" })).toEqual({ type: "error", message: TURN_PROTOCOL_MESSAGE })
    expect(nativeGatewayFrameToDelta({ event: "turn.text.appended", data: "{" })).toEqual({
      type: "error",
      message: TURN_PROTOCOL_MESSAGE,
    })
  })

  it("never shows server text for a failure, only fixed client text", () => {
    expect(frame("turn.failed", { code: "upstream_failed", message: "provider error" })).toEqual({
      type: "error",
      message: TURN_FAILED_MESSAGE,
      code: "upstream_failed",
    })
    expect(frame("turn.failed", { code: "turn_failed", message: "stack at /var/secret/path.rs:12" })).toEqual({
      type: "error",
      message: TURN_FAILED_MESSAGE,
      code: "turn_failed",
    })
  })

  it("treats a failure frame without a closed code as a protocol error", () => {
    expect(frame("turn.failed", { message: "provider error" })).toEqual({
      type: "error",
      message: TURN_PROTOCOL_MESSAGE,
    })
    expect(frame("turn.failed", { message: "x", code: "provider error: boom" })).toEqual({
      type: "error",
      message: TURN_PROTOCOL_MESSAGE,
    })
    expect(frame("subagent.failed", { id: "c1", message: "x" })).toEqual({
      type: "error",
      message: TURN_PROTOCOL_MESSAGE,
    })
  })

  it("branches on the provider credential code with fixed text", () => {
    expect(
      frame("turn.failed", { message: "provider requires authentication", code: "provider_credential_required" }),
    ).toEqual({
      type: "error",
      message: GATEWAY_FAILURE_MESSAGES.provider_credential_required,
      code: "provider_credential_required",
    })
  })

  it("turns the compaction event into the shared notice", () => {
    expect(frame("session.context.compacted", { message: "anything" })).toEqual({
      type: "compaction",
      message: COMPACTED_NOTICE,
    })
  })

  it("maps coded failures to their friendly messages", () => {
    expect(frame("turn.failed", { message: "too long", code: "context_length_exceeded" })).toEqual({
      type: "error",
      message: CONTEXT_OVERFLOW_MESSAGE,
      code: "context_length_exceeded",
    })
    expect(frame("turn.failed", { message: ACCOUNT_SUSPENDED_MESSAGE, code: "account_suspended" })).toEqual({
      type: "error",
      message: ACCOUNT_SUSPENDED_MESSAGE,
      code: "account_suspended",
    })
    const quota = frame("turn.failed", {
      message: "limit",
      code: "quota_exceeded",
      limit: { name: null, kind: "tokens", blockedUntil: null },
    })
    expect(quota.type === "error" && quota.code).toBe("quota_exceeded")
    expect(frame("turn.failed", { message: "server text", code: "content_policy_blocked" })).toEqual({
      type: "error",
      message: "Your organisation's content policy blocked this prompt. Change the prompt and try again.",
      code: "content_policy_blocked",
    })
    expect(frame("turn.failed", { message: "provider error", code: "forbidden" })).toEqual({
      type: "error",
      message: TURN_FAILED_MESSAGE,
      code: "forbidden",
    })
  })

  it("names the organisation control that refused a streamed turn, never the server text", () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["rate_limited", "Your organisation's rate limit was reached. Wait a minute, then try again."],
      ["provider_rate_limited", "The AI provider is limiting requests. Wait a minute, then try again."],
      [
        "budget_exceeded",
        "Your organisation's budget for this period has been used up. Ask your administrator to raise it.",
      ],
      ["model_not_available", "Your organisation does not allow this model for you. Choose another model."],
      [
        "tool_denied",
        "Your organisation's policy does not allow a tool this turn needed. Ask your administrator if you need it.",
      ],
      [
        "prompt_too_large_for_policy",
        "This message is too large to check against your organisation's content policy. Shorten it or send it in smaller parts.",
      ],
    ]
    for (const [code, message] of cases) {
      expect(frame("turn.failed", { message: "Matched internal rule 7 for project-falcon", code })).toEqual({
        type: "error",
        message,
        code,
      })
    }
  })

  it("shows the generic turn failure for a well-formed code this app does not know yet", () => {
    for (const code of ["client_tool_refused", "new_policy_refusal"]) {
      expect(frame("turn.failed", { message: "Matched internal rule 7", code })).toEqual({
        type: "error",
        message: TURN_FAILED_MESSAGE,
        code,
      })
    }
  })

  it("uses fixed wording for an Advisor block the turn contract does not list yet", () => {
    expect(frame("turn.failed", { message: "ADVISOR WARNING: rm -rf", code: "advisor_blocked" })).toEqual({
      type: "error",
      message: "Your organisation's Advisor blocked a risky tool call in this reply. Change the request and try again.",
      code: "advisor_blocked",
    })
  })

  it("uses fixed wording for a refusal code the turn contract does not list yet", () => {
    expect(frame("turn.failed", { message: "DLP: secret detected", code: "dlp_blocked" })).toEqual({
      type: "error",
      message:
        "Your organisation's data protection policy blocked this message. Remove the sensitive text and try again.",
      code: "dlp_blocked",
    })
  })

  it("tells the person a reply was withheld, not that their message was blocked", () => {
    const failed = frame("turn.failed", {
      message: "The reply was withheld because it matched this organisation's data-protection policy.",
      code: "dlp_reply_withheld",
    })
    expect(failed).toEqual({
      type: "error",
      message:
        "Your organisation's data protection policy withheld this reply because it contained protected information. Try asking in a different way.",
      code: "dlp_reply_withheld",
    })
    expect(JSON.stringify(failed)).not.toContain("Remove the sensitive text")
  })

  it("says the data protection policy could not be checked when it is unavailable", () => {
    expect(frame("turn.failed", { message: "x", code: "dlp_policy_unavailable" })).toEqual({
      type: "error",
      message:
        "Your organisation's data protection policy could not be checked, so nothing was sent. Try again shortly.",
      code: "dlp_policy_unavailable",
    })
  })

  it("still treats a hostile or oversized code as a protocol error", () => {
    for (const code of ["<script>alert(1)</script>", "a".repeat(65), "Rate_Limited", ""]) {
      expect(frame("turn.failed", { message: "x", code })).toEqual({ type: "error", message: TURN_PROTOCOL_MESSAGE })
    }
  })

  it("carries the finish reason and the refusal class of a finished turn", () => {
    expect(frame("turn.finished", { finishReason: "stop", refusalClass: null, policyHold: null })).toEqual({
      type: "done",
      finishReason: "stop",
      refusalClass: null,
      policyHold: null,
    })
    expect(
      frame("turn.finished", { finishReason: "policy_blocked", refusalClass: "network_outbound", policyHold: null }),
    ).toEqual({
      type: "done",
      finishReason: "policy_blocked",
      refusalClass: "network_outbound",
      policyHold: null,
    })
    expect(frame("turn.finished", { finishReason: "policy_block_limit", refusalClass: null, policyHold: null })).toEqual({
      type: "done",
      finishReason: "policy_block_limit",
      refusalClass: null,
      policyHold: null,
    })
  })

  it("accepts a saved assistant UUID and rejects malformed completion identity", () => {
    const assistantMessageId = "0192f7a0-0000-7000-8000-000000000007"
    const finish = { finishReason: "stop", refusalClass: null, policyHold: null }
    expect(frame("turn.finished", { ...finish, assistantMessageId })).toMatchObject({
      type: "done", assistantMessageId,
    })
    expect(frame("turn.finished", { ...finish, assistantMessageId: "untrusted" })).toEqual({
      type: "error", message: TURN_PROTOCOL_MESSAGE,
    })
  })

  it("carries the session hold when the session limit paused the chat", () => {
    const policyHold = {
      class: "network_outbound",
      heldAt: "2026-12-09T10:15:00Z",
      reason: "session_limit",
      acknowledgementRequired: true,
    }
    expect(
      frame("turn.finished", { finishReason: "policy_block_limit", refusalClass: "network_outbound", policyHold }),
    ).toEqual({
      type: "done",
      finishReason: "policy_block_limit",
      refusalClass: "network_outbound",
      policyHold,
    })
  })

  it("carries usage, retry and tool call frames through", () => {
    expect(frame("turn.usage.reported", { promptTokens: 10, completionTokens: 2, cacheReadTokens: 4 })).toEqual({
      type: "usage",
      promptTokens: 10,
      completionTokens: 2,
      cacheReadTokens: 4,
    })
    expect(frame("turn.provider.retried", { stage: "waiting" })).toEqual({ type: "provider_retry", stage: "waiting" })
    expect(frame("turn.tool_call.requested", { id: "c1", name: "read", arguments: "{}" })).toEqual({
      type: "tool_call",
      id: "c1",
      name: "read",
    })
    expect(frame("turn.rate_limit.reported", { remainingTokens: 1, limitTokens: 2, resetTokensMs: null })).toEqual({
      type: "rate_limit",
    })
  })

  it("turns a soft budget warning into a notice, not a failure", () => {
    expect(
      frame("turn.budget.warned", {
        scope: "tenant",
        period: "daily",
        limit: "tokens",
        periodStart: "2026-11-28T00:00:00Z",
      }),
    ).toEqual({
      type: "budget_warning",
      notice: { scope: "tenant", period: "daily", limit: "tokens", periodStart: "2026-11-28T00:00:00Z" },
    })
  })

  it("maps a tool approval request to a prompt delta with every field", () => {
    const approval = {
      id: "0b0c7e5e-3f4a-4c4e-9d0e-7a1b2c3d4e5f",
      toolName: "lookup_find",
      serverName: "lookup",
      argumentsSummary: '{"q":"needle"}',
      sessionApproval: true,
      expiresAt: "2026-11-30T12:02:00Z",
    }
    expect(frame("turn.approval.requested", approval)).toEqual({ type: "approval_requested", ...approval })
  })

  it("maps every tool approval outcome to a resolved delta", () => {
    const id = "0b0c7e5e-3f4a-4c4e-9d0e-7a1b2c3d4e5f"
    for (const outcome of ["allowed_once", "allowed_for_session", "denied", "timed_out"] as const) {
      expect(frame("turn.approval.resolved", { id, outcome })).toEqual({ type: "approval_resolved", id, outcome })
    }
  })

  it("refuses a tool approval frame outside the contract", () => {
    expect(
      frame("turn.approval.requested", {
        id: "a1",
        toolName: "lookup_find",
        serverName: "lookup",
        argumentsSummary: "{}",
        sessionApproval: "yes",
        expiresAt: "2026-11-30T12:02:00Z",
      }),
    ).toEqual({ type: "error", message: TURN_PROTOCOL_MESSAGE })
    expect(frame("turn.approval.resolved", { id: "a1", outcome: "approved" })).toEqual({
      type: "error",
      message: TURN_PROTOCOL_MESSAGE,
    })
  })

  it("skips a notice this app cannot read and still fails on an unknown failure", () => {
    expect(frame("turn.quota.warned", { anything: 1 })).toEqual({ type: "notice_skipped" })
    expect(frame("turn.budget.warned", { scope: "project" })).toEqual({ type: "notice_skipped" })
    expect(frame("turn.budget.failed", {})).toEqual({ type: "error", message: TURN_PROTOCOL_MESSAGE })
  })
})
