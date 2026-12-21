import { describe, expect, it } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { assertSameUsageReplay, type RecordedUsage } from "./usage-replay"

const recorded: RecordedUsage = {
  userId: "b0000000-0000-4000-8000-0000000000b1",
  agentId: null,
  usageSource: "tui",
  personaName: "build",
  sessionId: "s-1",
  traceId: "t-1",
  model: "gpt-x",
  provider: "openai",
  inputTokens: 100,
  outputTokens: 10,
  reasoningTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  measurementSource: "reported",
  reservationId: null,
  latencyMs: 40,
}

function reused(change: Partial<RecordedUsage>): unknown {
  try {
    assertSameUsageReplay(recorded, { ...recorded, ...change })
    return null
  } catch (error) {
    return error
  }
}

describe("usage record replay check", () => {
  it("accepts a replay that carries the same usage", () => {
    expect(reused({})).toBeNull()
  })

  it("refuses a reused Idempotency-Key whose usage differs with 409 idempotency_key_reused", () => {
    for (const change of [
      { inputTokens: 101 },
      { outputTokens: 11 },
      { model: "gpt-y" },
      { provider: "anthropic" },
      { sessionId: "s-2" },
      { reservationId: "c0000000-0000-4000-8000-0000000000c1" },
      { measurementSource: "estimated" as const },
      { userId: "b0000000-0000-4000-8000-0000000000b2" },
      { personaName: "code-review" },
      { personaName: null },
    ]) {
      const error = reused(change)
      expect(error).toBeInstanceOf(ApiError)
      expect((error as ApiError).status).toBe(409)
      expect((error as ApiError).code).toBe("idempotency_key_reused")
    }
  })
})
