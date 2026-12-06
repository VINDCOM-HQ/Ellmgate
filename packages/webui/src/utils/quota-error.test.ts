import { TURN_TERMINAL_EVENTS } from "@vindcom/platform-core/gateway-api/turn-events"
import { afterEach, describe, expect, it } from "bun:test"
import { fetchSse } from "./sse-fetch"
import { messageFromError } from "./gateway-error-message"
import { nativeGatewayFrameToDelta } from "./parse-native-gateway-sse"
import { QuotaExceededError, quotaExceededMessage, quotaLimitFrom } from "./quota-error"

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

const contractBody = {
  error: {
    code: "quota_exceeded",
    message: "server text",
    status: 403,
    details: { limit: { name: "Team cap", kind: "cost", blockedUntil: "2026-09-01T00:00:00Z" } },
  },
}

describe("quota_exceeded mapping", () => {
  it("reads the limit from the HTTP body contract", () => {
    expect(quotaLimitFrom(contractBody)).toEqual({
      name: "Team cap",
      kind: "cost",
      blockedUntil: "2026-09-01T00:00:00Z",
    })
    expect(quotaLimitFrom(null)).toEqual({ name: null, kind: "tokens", blockedUntil: null })
  })

  it("names the limit, its kind and the reset", () => {
    expect(quotaExceededMessage({ name: "Team cap", kind: "cost", blockedUntil: "2026-09-01T00:00:00Z" })).toBe(
      'Usage limit reached: the "Team cap" cost limit has been exceeded. It resets at 2026-09-01 00:00 UTC.',
    )
    expect(quotaExceededMessage({ name: null, kind: "tokens", blockedUntil: null })).toBe(
      "Usage limit reached: your token limit has been exceeded. Contact your administrator to raise it.",
    )
  })

  it("fetchSse raises a QuotaExceededError on a 403 quota response", async () => {
    globalThis.fetch = Object.assign(
      async () =>
        new Response(JSON.stringify(contractBody), {
          status: 403,
          headers: { "x-ellmgate-error-code": "quota_exceeded", "content-type": "application/json" },
        }),
      { preconnect: realFetch.preconnect },
    )
    const failure = await fetchSse(
      "https://gateway.test/api/v1/chat",
      { method: "POST" },
      () => {},
      new AbortController().signal,
      { terminalEvents: TURN_TERMINAL_EVENTS },
    ).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(QuotaExceededError)
    expect(messageFromError(failure)).toBe(
      'Usage limit reached: the "Team cap" cost limit has been exceeded. It resets at 2026-09-01 00:00 UTC.',
    )
  })

  it("maps a streaming quota error frame", () => {
    expect(
      nativeGatewayFrameToDelta({
        event: "turn.failed",
        data: JSON.stringify({
          code: "quota_exceeded",
          message: "server text",
          limit: { name: "Daily", kind: "tokens", blockedUntil: null },
        }),
      }),
    ).toEqual({
      type: "error",
      code: "quota_exceeded",
      message:
        'Usage limit reached: the "Daily" token limit has been exceeded. Contact your administrator to raise it.',
    })
  })

  it("maps a cost quota frame with a reset and falls back for a body without a limit", () => {
    expect(
      nativeGatewayFrameToDelta({
        event: "turn.failed",
        data: JSON.stringify({
          code: "quota_exceeded",
          message: "server text",
          limit: { name: null, kind: "cost", blockedUntil: "2026-09-01T00:00:00Z" },
        }),
      }),
    ).toEqual({
      type: "error",
      code: "quota_exceeded",
      message: "Usage limit reached: your cost limit has been exceeded. It resets at 2026-09-01 00:00 UTC.",
    })
    expect(quotaLimitFrom({ error: "Token limit exceeded" })).toEqual({
      name: null,
      kind: "tokens",
      blockedUntil: null,
    })
  })
})
