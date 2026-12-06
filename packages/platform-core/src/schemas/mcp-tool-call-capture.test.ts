import { describe, expect, test } from "bun:test"
import { McpToolCallCapture } from "./mcp-tool-call-capture"

function call(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    occurredAt: "2026-11-28T09:30:00.000Z",
    mcpServerId: "11111111-1111-4111-8111-111111111111",
    toolName: "search",
    wireName: "jira_search",
    surface: "agentic",
    userId: "22222222-2222-4222-8222-222222222222",
    outcome: "completed",
    isError: false,
    durationMs: 12,
    payloadsWithheld: false,
    arguments: "{}",
    result: "ok",
    argumentsTruncated: false,
    resultTruncated: false,
    ...overrides,
  }
}

describe("McpToolCallCapture.Call", () => {
  test("accepts a redacted call and a withheld call that carries no payload", () => {
    expect(McpToolCallCapture.Call.safeParse(call()).success).toBe(true)
    expect(
      McpToolCallCapture.Call.safeParse(
        call({ payloadsWithheld: true, arguments: undefined, result: undefined, outcome: "timed_out" }),
      ).success,
    ).toBe(true)
  })

  test("refuses a withheld call that still carries a payload", () => {
    expect(McpToolCallCapture.Call.safeParse(call({ payloadsWithheld: true, result: undefined })).success).toBe(false)
    expect(McpToolCallCapture.Call.safeParse(call({ payloadsWithheld: true, arguments: undefined })).success).toBe(
      false,
    )
  })

  test("caps each payload at 64 KiB of UTF-8", () => {
    const cap = McpToolCallCapture.PAYLOAD_MAX_BYTES
    expect(McpToolCallCapture.Call.safeParse(call({ result: "a".repeat(cap) })).success).toBe(true)
    expect(McpToolCallCapture.Call.safeParse(call({ result: "a".repeat(cap + 1) })).success).toBe(false)
    expect(McpToolCallCapture.Call.safeParse(call({ arguments: "é".repeat(cap / 2 + 1) })).success).toBe(false)
  })

  test("refuses an unknown outcome, surface or field", () => {
    expect(McpToolCallCapture.Call.safeParse(call({ outcome: "denied" })).success).toBe(false)
    expect(McpToolCallCapture.Call.safeParse(call({ surface: "browser" })).success).toBe(false)
    expect(McpToolCallCapture.Call.safeParse(call({ password: "x" })).success).toBe(false)
  })

  test("holds at most four calls in a batch", () => {
    const four = Array.from({ length: McpToolCallCapture.CALLS_PER_BATCH }, () => call())
    expect(McpToolCallCapture.Batch.safeParse({ calls: four }).success).toBe(true)
    expect(McpToolCallCapture.Batch.safeParse({ calls: [...four, call()] }).success).toBe(false)
    expect(McpToolCallCapture.Batch.safeParse({ calls: [] }).success).toBe(false)
  })
})
