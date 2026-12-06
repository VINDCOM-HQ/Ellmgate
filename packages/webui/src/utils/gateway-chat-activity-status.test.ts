import { describe, expect, it } from "bun:test"
import {
  AWAITING_APPROVAL_LABEL,
  gatewayChatActivityDetail,
  gatewayChatActivityLabel,
  truncateThinkingPreview,
} from "./gateway-chat-activity-status"
import type { SubagentRun } from "@/utils/subagent-runs"

function run(overrides: Partial<SubagentRun> & Pick<SubagentRun, "status">): SubagentRun {
  return {
    id: "call_1",
    subagentType: "explore",
    description: "Research",
    prompt: "Look up APIs",
    response: "",
    ...overrides,
  }
}

describe("gatewayChatActivityLabel", () => {
  it("shows thinking when idle stream", () => {
    expect(
      gatewayChatActivityLabel({
        hasStreamingText: false,
        hasStreamingReasoning: false,
        runningSubagents: [],
      }),
    ).toBe("Thinking…")
  })

  it("shows reasoning when thinking tokens stream", () => {
    expect(
      gatewayChatActivityLabel({
        hasStreamingText: false,
        hasStreamingReasoning: true,
        runningSubagents: [],
      }),
    ).toBe("Reasoning…")
  })

  it("shows writing when assistant text is streaming", () => {
    expect(
      gatewayChatActivityLabel({
        hasStreamingText: true,
        hasStreamingReasoning: false,
        runningSubagents: [],
      }),
    ).toBe("Writing…")
  })

  it("prefers calling agent over writing", () => {
    expect(
      gatewayChatActivityLabel({
        hasStreamingText: true,
        hasStreamingReasoning: true,
        runningSubagents: [run({ status: "running", subagentType: "test-writer" })],
      }),
    ).toBe("Calling test-writer…")
  })

  it("shows using tool while managed tool runs", () => {
    expect(
      gatewayChatActivityLabel({
        hasStreamingText: true,
        hasStreamingReasoning: false,
        runningSubagents: [],
        runningTools: [{ id: "call_1", toolName: "web_search" }],
      }),
    ).toBe("Using web search…")
  })

  it("summarizes multiple running tools", () => {
    expect(
      gatewayChatActivityLabel({
        hasStreamingText: false,
        hasStreamingReasoning: false,
        runningSubagents: [],
        runningTools: [
          { id: "a", toolName: "web_search" },
          { id: "b", toolName: "read_file" },
        ],
      }),
    ).toBe("Using 2 tools…")
  })

  it("summarizes multiple running agents", () => {
    expect(
      gatewayChatActivityLabel({
        hasStreamingText: false,
        hasStreamingReasoning: false,
        runningSubagents: [
          run({ status: "running", id: "a", subagentType: "explore" }),
          run({ status: "running", id: "b", subagentType: "code-review" }),
        ],
      }),
    ).toBe("Calling 2 agents…")
  })
})

describe("gatewayChatActivityDetail", () => {
  it("shows streaming reasoning text", () => {
    expect(
      gatewayChatActivityDetail({
        streamingReasoning: "Need to compare auth flows first.",
        runningSubagents: [],
      }),
    ).toBe("Need to compare auth flows first.")
  })

  it("shows subagent task description while calling", () => {
    expect(
      gatewayChatActivityDetail({
        streamingReasoning: "",
        runningSubagents: [run({ status: "running", description: "Scan repository layout" })],
      }),
    ).toBe("Scan repository layout")
  })
})

describe("activity while a tool approval is pending", () => {
  const approval = { toolName: "lookup_find", serverName: "lookup" }

  it("says the turn is waiting for the person over tools, agents and text", () => {
    expect(
      gatewayChatActivityLabel({
        hasStreamingText: true,
        hasStreamingReasoning: true,
        runningSubagents: [run({ status: "running" })],
        runningTools: [{ id: "a", toolName: "web_search" }],
        pendingApprovals: [approval],
      }),
    ).toBe(AWAITING_APPROVAL_LABEL)
  })

  it("names the tool and server waiting for approval", () => {
    expect(
      gatewayChatActivityDetail({
        streamingReasoning: "thinking",
        runningSubagents: [],
        pendingApprovals: [approval, { toolName: "fetch_page", serverName: "" }],
      }),
    ).toBe("lookup find on lookup, fetch page on a server")
  })

  it("goes back to the normal label once nothing is pending", () => {
    expect(
      gatewayChatActivityLabel({
        hasStreamingText: false,
        hasStreamingReasoning: false,
        runningSubagents: [],
        pendingApprovals: [],
      }),
    ).toBe("Thinking…")
  })
})

describe("truncateThinkingPreview", () => {
  it("truncates long reasoning", () => {
    const text = "x".repeat(700)
    expect(truncateThinkingPreview(text).length).toBe(600)
  })
})
