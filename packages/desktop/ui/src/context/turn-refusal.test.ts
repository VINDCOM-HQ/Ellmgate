import { describe, expect, test } from "bun:test"
import { recordedExchange } from "@ellmgate-ai/sdk/testing"
import { MAX_REFUSAL_SUGGESTIONS, classifyTurnRefusal } from "./turn-refusal"

const suggestion = { providerId: "gateway", modelId: "sonnet" }

describe("classifyTurnRefusal", () => {
  test("reads the recorded model_not_available refusal with its suggestions", () => {
    const exchange = recordedExchange("startTurn", "model-not-available")
    expect(classifyTurnRefusal(exchange.response.body)).toEqual({
      code: "model_not_available",
      suggestions: [{ providerId: "anthropic", modelId: "claude-sonnet" }],
    })
  })

  test("reads the recorded config_pending refusal", () => {
    expect(classifyTurnRefusal(recordedExchange("startTurn", "config-pending").response.body)).toEqual({
      code: "config_pending",
    })
  })

  test("reads the recorded config_offline_expired refusal", () => {
    expect(classifyTurnRefusal(recordedExchange("startTurn", "config-offline-expired").response.body)).toEqual({
      code: "config_offline_expired",
    })
  })

  test("reads a turn error carried on a reply or a session.turn.failed event", () => {
    expect(
      classifyTurnRefusal({ code: "model_not_available", message: "x", details: { suggestions: [suggestion] } }),
    ).toEqual({ code: "model_not_available", suggestions: [suggestion] })
    expect(classifyTurnRefusal({ code: "config_pending", message: "wait" })).toEqual({ code: "config_pending" })
  })

  test("reads device_key_unavailable with its safe reason category", () => {
    expect(
      classifyTurnRefusal({
        error: {
          code: "device_key_unavailable",
          message: "internal",
          status: 503,
          details: { reason: "helper_signature_rejected" },
        },
      }),
    ).toEqual({ code: "device_key_unavailable", reason: "helper_signature_rejected" })
    expect(
      classifyTurnRefusal({ code: "device_key_unavailable", message: "m", details: { reason: "helper_untrusted" } }),
    ).toEqual({ code: "device_key_unavailable", reason: "helper_untrusted" })
  })

  test("keeps an unknown device key reason as unknown rather than echoing it", () => {
    for (const reason of ["something_new", 42, undefined]) {
      expect(classifyTurnRefusal({ error: { code: "device_key_unavailable", details: { reason } } })).toEqual({
        code: "device_key_unavailable",
        reason: "unknown",
      })
    }
  })

  test("caps the raw list before validating and drops malformed suggestions", () => {
    const many = Array.from({ length: MAX_REFUSAL_SUGGESTIONS + 5 }, (_, index) => ({
      providerId: "gateway",
      modelId: `m${index}`,
    }))
    const result = classifyTurnRefusal({
      error: {
        code: "model_not_available",
        details: { suggestions: [{ providerId: "", modelId: "x" }, { providerId: 3 }, "bad", ...many] },
      },
    })
    expect(result).toEqual({ code: "model_not_available", suggestions: many.slice(0, MAX_REFUSAL_SUGGESTIONS - 3) })
  })

  test("reads the recorded policy_hold refusal", () => {
    expect(classifyTurnRefusal(recordedExchange("startTurn", "policy-hold").response.body)).toEqual({
      code: "policy_hold",
    })
  })

  test("reads engine_update_required from a request refusal", () => {
    expect(
      classifyTurnRefusal({ error: { code: "engine_update_required", message: "Update Ellmgate", status: 409 } }),
    ).toEqual({ code: "engine_update_required" })
  })

  test("ignores old named errors and unrelated or hostile values", () => {
    expect(classifyTurnRefusal(undefined)).toBeNull()
    expect(classifyTurnRefusal("model_not_available")).toBeNull()
    expect(classifyTurnRefusal({ error: { code: "quota_exceeded" } })).toBeNull()
    expect(classifyTurnRefusal({ name: "ModelNotAvailableError", data: { message: "x" } })).toBeNull()
    expect(classifyTurnRefusal(new Error("model_not_available"))).toBeNull()
    expect(classifyTurnRefusal({ code: "function toString() { [native code] }" })).toBeNull()
  })
})
