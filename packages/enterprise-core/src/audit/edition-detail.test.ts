import { describe, expect, it } from "bun:test"
import { AuditEvent } from "./event-schema"
import {
  isEnterpriseDeviceEvent,
  reduceDeviceEvent,
  reduceGatewayChatDetails,
  reduceToolApprovalDetails,
} from "./edition-detail"

const TENANT = "00000000-0000-0000-0000-000000000000"
const ACTOR = { entraObjectId: "engine", email: "agent@ellmgate.invalid", displayName: "Ellmgate Engine", roles: [] }
const MACHINE = { hostname: "redacted", osVersion: "linux x86_64", agentVersion: "1.4.0", agentType: "tui" as const }

function event(input: Pick<AuditEvent.Event, "category" | "action" | "details">): AuditEvent.Event {
  return AuditEvent.Event.parse({
    ...input,
    eventId: AuditEvent.resolveEventId(input.category, input.action),
    timestamp: "2026-12-09T00:00:00.000Z",
    tenantId: TENANT,
    actor: ACTOR,
    machine: MACHINE,
  })
}

const toolCallDetails = {
  sessionId: "ses_1",
  toolName: "bash",
  pattern: "hkdf-hmac-sha256:v1:" + "a".repeat(64),
  ruleSource: "admin" as const,
  matchedRule: "rule",
  outcome: "success" as const,
  latencyMs: 12,
  errorMessage: "boom",
  serverName: "github",
  resourceUri: "file:///x",
}

describe("reduceDeviceEvent with the auditTrail licence", () => {
  it("keeps every event whole, machine included", () => {
    const allowed = event({ category: "tool_call", action: "allowed", details: toolCallDetails })
    expect(reduceDeviceEvent(allowed, true)).toEqual({
      eventId: 2000,
      timestamp: allowed.timestamp,
      category: "tool_call",
      action: "allowed",
      machine: MACHINE,
      details: allowed.details,
    })
  })
})

describe("reduceDeviceEvent without the auditTrail licence", () => {
  it("drops allowed and executed tool calls and every advisor event", () => {
    expect(
      reduceDeviceEvent(event({ category: "tool_call", action: "allowed", details: toolCallDetails }), false),
    ).toBe(null)
    expect(
      reduceDeviceEvent(event({ category: "tool_call", action: "executed", details: toolCallDetails }), false),
    ).toBe(null)
    for (const action of ["passed", "intervention", "fail_closed", "provider_error"] as const) {
      expect(
        reduceDeviceEvent(event({ category: "advisor", action, details: { sessionId: "s", toolName: "bash" } }), false),
      ).toBe(null)
    }
  })

  it("keeps blocked and approval tool calls with the tool name and decision only", () => {
    for (const action of ["denied", "ask_approved", "ask_rejected"] as const) {
      const reduced = reduceDeviceEvent(event({ category: "tool_call", action, details: toolCallDetails }), false)
      expect(reduced?.details).toEqual({ sessionId: "ses_1", toolName: "bash", ruleSource: "admin" })
      expect(reduced?.machine).toBe(null)
      expect(reduced?.action).toBe(action)
    }
  })

  it("keeps session and model outcomes without counts, durations or messages", () => {
    const session = event({
      category: "session",
      action: "completed",
      details: {
        sessionId: "s",
        agentName: "build",
        modelId: "m",
        providerId: "p",
        durationMs: 5,
        tokenCount: 9,
        toolCallCount: 2,
        errorMessage: "e",
        sharedId: "x",
        tag: "t",
      },
    })
    expect(reduceDeviceEvent(session, false)?.details).toEqual({ sessionId: "s", modelId: "m", providerId: "p" })
    const model = event({
      category: "model_access",
      action: "provider_error",
      details: { sessionId: "s", modelId: "m", providerId: "p", errorMessage: "e", tokensUsed: 4 },
    })
    expect(reduceDeviceEvent(model, false)?.details).toEqual({ sessionId: "s", modelId: "m", providerId: "p" })
  })

  it("strips the matched pattern and preview from security events and the message from sign-ins", () => {
    const security = event({
      category: "security",
      action: "secret_redacted",
      details: {
        matchType: "aws_key",
        matchPattern: "AKIA",
        severity: "high",
        actionTaken: "redact",
        redactedPreview: "AK**",
        toolName: "bash",
      },
    })
    expect(reduceDeviceEvent(security, false)?.details).toEqual({
      matchType: "aws_key",
      severity: "high",
      actionTaken: "redact",
      toolName: "bash",
    })
    const signIn = event({
      category: "auth",
      action: "login_failure",
      details: { reason: "sign_in_rejected", method: "pkce", errorMessage: "invalid_grant" },
    })
    expect(reduceDeviceEvent(signIn, false)?.details).toEqual({ reason: "sign_in_rejected", method: "pkce" })
  })

  it("keeps configuration and tamper events whole apart from the machine", () => {
    const tamper = event({
      category: "config",
      action: "integrity_failure",
      details: { reason: "audit_queue_tampered", firstSequence: 1, lastSequence: 4 },
    })
    const reduced = reduceDeviceEvent(tamper, false)
    expect(reduced?.details).toEqual(tamper.details)
    expect(reduced?.machine).toBe(null)
  })

  it("names the Enterprise-only device events", () => {
    expect(isEnterpriseDeviceEvent({ category: "tool_call", action: "allowed" })).toBe(true)
    expect(isEnterpriseDeviceEvent({ category: "tool_call", action: "denied" })).toBe(false)
    expect(isEnterpriseDeviceEvent({ category: "advisor", action: "passed" })).toBe(true)
    expect(isEnterpriseDeviceEvent({ category: "config", action: "integrity_failure" })).toBe(false)
  })
})

describe("reduceGatewayChatDetails", () => {
  const details = {
    modelId: "m",
    providerId: "p",
    promptTokens: 1,
    completionTokens: 2,
    durationMs: 3,
    userAgent: "ua",
    integrationKeyId: null,
    authMethod: "oidc",
    wireUserHash: "h",
    sessionId: "s",
    llmToolCallCount: 4,
    attachmentCount: 5,
    attachmentBytes: 6,
  }

  it("keeps everything with the licence", () => {
    expect(reduceGatewayChatDetails(details, true)).toEqual(details)
  })

  it("keeps only the model, provider, auth method, key and session without it", () => {
    expect(reduceGatewayChatDetails(details, false)).toEqual({
      modelId: "m",
      providerId: "p",
      integrationKeyId: null,
      authMethod: "oidc",
      sessionId: "s",
    })
  })
})

describe("reduceToolApprovalDetails", () => {
  const details = { requestId: "r", sessionId: null, toolName: "github__create_issue", serverName: "github" }

  it("strips the MCP server name without the licence", () => {
    expect(reduceToolApprovalDetails(details, false)).toEqual({
      requestId: "r",
      sessionId: null,
      toolName: "github__create_issue",
    })
    expect(reduceToolApprovalDetails(details, true)).toEqual(details)
  })
})

describe("harness audit actions", () => {
  const harnessDetails = {
    sessionId: "ses_1",
    toolName: "check-tests",
    ruleSource: "default" as const,
    class: "digest_mismatch",
    index: 2,
    costMicroUsd: 1250,
    tokens: 900,
  }
  const communityActions = [
    "trigger_refused",
    "loop_started",
    "loop_selected",
    "loop_finished",
    "lesson_refused",
  ] as const
  const enterpriseActions = ["trigger_fired", "loop_candidate", "lesson_stored", "lesson_retired"] as const

  it("numbers the nine harness actions 2008 to 2016", () => {
    const ids = [
      "trigger_fired",
      "trigger_refused",
      "loop_started",
      "loop_candidate",
      "loop_selected",
      "loop_finished",
      "lesson_stored",
      "lesson_refused",
      "lesson_retired",
    ].map((action) => AuditEvent.resolveEventId("tool_call", action))
    expect(ids).toEqual([2008, 2009, 2010, 2011, 2012, 2013, 2014, 2015, 2016])
  })

  it("keeps every harness action whole, cost and tokens included, with the auditTrail licence", () => {
    for (const action of [...communityActions, ...enterpriseActions]) {
      const whole = event({ category: "tool_call", action, details: harnessDetails })
      expect(reduceDeviceEvent(whole, true)?.details).toEqual(harnessDetails)
    }
  })

  it("keeps only the decisions without the licence", () => {
    for (const action of communityActions) {
      const reduced = reduceDeviceEvent(event({ category: "tool_call", action, details: harnessDetails }), false)
      expect(reduced?.details).toEqual({ sessionId: "ses_1", toolName: "check-tests", ruleSource: "default" })
      expect(reduced?.machine).toBe(null)
    }
    for (const action of enterpriseActions) {
      expect(reduceDeviceEvent(event({ category: "tool_call", action, details: harnessDetails }), false)).toBe(null)
      expect(isEnterpriseDeviceEvent({ category: "tool_call", action })).toBe(true)
    }
  })
})
