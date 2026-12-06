import { describe, expect, test } from "bun:test"
import {
  MCP_CAPTURE_EXPLANATION,
  MCP_CAPTURE_OFF_NOTE,
  describeCapturedOutcome,
  describeCapturedPayload,
  readCapturedCalls,
} from "./mcp-tool-call-captures-view"

describe("describeCapturedOutcome", () => {
  test("names each outcome and flags a tool error", () => {
    expect(describeCapturedOutcome({ outcome: "completed", isError: false }).label).toBe("Completed")
    expect(describeCapturedOutcome({ outcome: "completed", isError: true }).label).toBe("Tool reported an error")
    expect(describeCapturedOutcome({ outcome: "timed_out", isError: false }).label).toBe("Timed out")
    expect(describeCapturedOutcome({ outcome: "failed", isError: false }).label).toBe("Failed")
    expect(describeCapturedOutcome({ outcome: "something", isError: false }).label).toBe("Unknown")
  })
})

describe("describeCapturedPayload", () => {
  test("a withheld call says why there is no payload", () => {
    expect(describeCapturedPayload({ payloadsWithheld: true, value: null, truncated: false })).toContain("not stored")
  })

  test("a truncated payload says it was cut", () => {
    expect(describeCapturedPayload({ payloadsWithheld: false, value: "abc", truncated: true })).toBe(
      "abc\n\n(cut at 64 KiB)",
    )
  })

  test("an empty payload reads as none", () => {
    expect(describeCapturedPayload({ payloadsWithheld: false, value: null, truncated: false })).toBe("None")
  })
})

describe("readCapturedCalls", () => {
  test("keeps only well formed rows", () => {
    const rows = readCapturedCalls({
      data: [
        {
          id: "f0000000-0000-4000-8000-000000000006",
          occurredAt: "2026-11-28T09:30:00.000Z",
          toolName: "search",
          wireName: "jira_search",
          surface: "engine",
          userId: "u",
          integrationKeyId: null,
          requestId: null,
          sessionId: null,
          outcome: "completed",
          isError: false,
          durationMs: 3,
          payloadsWithheld: false,
          arguments: "{}",
          result: "ok",
          argumentsTruncated: false,
          resultTruncated: false,
        },
        { id: 3 },
      ],
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.toolName).toBe("search")
    expect(readCapturedCalls(null)).toEqual([])
  })
})

describe("capture copy", () => {
  test("says what is captured, that payloads are redacted and sealed, and uses no dashes", () => {
    expect(MCP_CAPTURE_EXPLANATION).toContain("redacted")
    expect(MCP_CAPTURE_EXPLANATION).toContain("64 KiB")
    expect(MCP_CAPTURE_EXPLANATION).toContain("Without")
    for (const text of [MCP_CAPTURE_EXPLANATION, MCP_CAPTURE_OFF_NOTE]) expect(text).not.toMatch(/[–—]/)
  })
})
