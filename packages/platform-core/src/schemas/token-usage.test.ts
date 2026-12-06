import { describe, it, expect } from "bun:test"
import { TokenUsage } from "@vindcom/platform-core/schemas/token-usage"

describe("TokenUsage.Event traceId", () => {
  it("accepts optional traceId", () => {
    const event = TokenUsage.Event.parse({
      sessionId: "sess-1",
      model: "claude-sonnet",
      provider: "anthropic",
      inputTokens: 100,
      outputTokens: 50,
      occurredAt: new Date().toISOString(),
      traceId: "trace_abc123",
    })
    expect(event.traceId).toBe("trace_abc123")
  })

  it("accepts optional latencyMs", () => {
    const event = TokenUsage.Event.parse({
      sessionId: "sess-1",
      model: "claude-sonnet",
      provider: "anthropic",
      inputTokens: 100,
      outputTokens: 50,
      occurredAt: new Date().toISOString(),
      latencyMs: 900,
    })
    expect(event.latencyMs).toBe(900)
  })
})
