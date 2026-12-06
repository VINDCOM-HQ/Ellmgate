import { describe, expect, it } from "bun:test"
import {
  humanizeSubagentErrorMessage,
  subagentRunErrorMessage,
  subagentRunShowsResponseBody,
} from "./subagent-run-error-message"
import type { SubagentRun } from "@/utils/subagent-runs"

function run(overrides: Partial<SubagentRun> & Pick<SubagentRun, "status">): SubagentRun {
  return {
    id: "call_1",
    subagentType: "test-writer",
    description: "Unit tests",
    prompt: "Write tests",
    response: "",
    ...overrides,
  }
}

describe("subagentRunErrorMessage", () => {
  it("prefers errorMessage over response", () => {
    expect(
      subagentRunErrorMessage(
        run({
          status: "error",
          errorMessage: "Permission denied",
          response: "Tool failed: other",
        }),
      ),
    ).toBe("Permission denied")
  })

  it("falls back to response when errorMessage is missing", () => {
    expect(
      subagentRunErrorMessage(run({ status: "error", response: "Tool failed: managed task tool stream failed" })),
    ).toBe("Sub-agent task failed")
  })

  it("humanizes stream decode interruption", () => {
    expect(humanizeSubagentErrorMessage("task stream read: error decoding response body")).toContain(
      "stream was cut off",
    )
  })

  it("humanizes admin console unavailable", () => {
    expect(humanizeSubagentErrorMessage("Tool failed: admin console unavailable")).toContain(
      "Admin Console is not reachable",
    )
  })

  it("uses default when error has no details", () => {
    expect(subagentRunErrorMessage(run({ status: "error" }))).toBe("Sub-agent task failed")
  })
})

describe("subagentRunShowsResponseBody", () => {
  it("hides duplicate error text in the body", () => {
    const failed = run({
      status: "error",
      errorMessage: "Stream failed",
      response: "Stream failed",
    })
    expect(subagentRunShowsResponseBody(failed)).toBe(false)
  })

  it("shows partial output before failure", () => {
    const failed = run({
      status: "error",
      errorMessage: "Stream failed",
      response: "Partial test output",
    })
    expect(subagentRunShowsResponseBody(failed)).toBe(true)
  })
})
