import { describe, expect, test } from "bun:test"
import { childSessions, compactCount, compactDuration, summarizeChild } from "./child-stats"

describe("childSessions", () => {
  test("keeps direct children of the parent, newest first", () => {
    const sessions = [
      { id: "p", title: "parent", updatedAt: "1970-01-01T00:00:00.009Z" },
      { id: "c1", title: "one", parentId: "p", updatedAt: "1970-01-01T00:00:00.001Z" },
      { id: "c2", title: "two", parentId: "p", updatedAt: "1970-01-01T00:00:00.005Z" },
      { id: "x", title: "other", parentId: "q", updatedAt: "1970-01-01T00:00:00.007Z" },
    ]
    expect(childSessions(sessions, "p").map((session) => session.id)).toEqual(["c2", "c1"])
  })
})

describe("summarizeChild", () => {
  test("totals assistant usage, tool calls and elapsed time", () => {
    const summary = summarizeChild({
      session: { id: "c1", title: "task" },
      busy: false,
      toolCallsIn: (id) => (id === "a1" ? 2 : 0),
      messages: [
        { id: "u1", role: "user", createdAt: "1970-01-01T00:00:00.100Z" },
        {
          id: "a1",
          role: "assistant",
          createdAt: "1970-01-01T00:00:00.150Z",
          completedAt: "1970-01-01T00:00:00.900Z",
          usage: { inputTokens: 10, outputTokens: 5 },
          cost: 0.5,
        },
        {
          id: "a2",
          role: "assistant",
          createdAt: "1970-01-01T00:00:00.200Z",
          completedAt: "1970-01-01T00:00:00.400Z",
          usage: { inputTokens: 1, outputTokens: 1 },
        },
      ],
    })
    expect(summary).toEqual({
      id: "c1",
      title: "task",
      busy: false,
      toolCalls: 2,
      inputTokens: 11,
      outputTokens: 6,
      cost: 0.5,
      duration: 800,
    })
  })

  test("reports zero duration without a completion", () => {
    const summary = summarizeChild({
      session: { id: "c", title: "t" },
      busy: true,
      toolCallsIn: () => 0,
      messages: [{ id: "u", role: "user", createdAt: "1970-01-01T00:00:00.005Z" }],
    })
    expect(summary.duration).toBe(0)
    expect(
      summarizeChild({ session: { id: "e", title: "" }, busy: true, toolCallsIn: () => 0, messages: [] }).duration,
    ).toBe(0)
  })
})

describe("formatters", () => {
  test("compactCount abbreviates thousands and millions", () => {
    expect(compactCount(999)).toBe("999")
    expect(compactCount(1500)).toBe("1.5K")
    expect(compactCount(2_000_000)).toBe("2.0M")
  })

  test("compactDuration picks a unit", () => {
    expect(compactDuration(500)).toBe("500ms")
    expect(compactDuration(1500)).toBe("1.5s")
    expect(compactDuration(125_000)).toBe("2m5s")
  })
})
