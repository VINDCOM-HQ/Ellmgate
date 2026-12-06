import { describe, expect, it } from "bun:test"

import { reduceSubagentRuns } from "./subagent-runs"

describe("reduceSubagentRuns", () => {
  it("tracks start, delta, and done for a sub-agent run", () => {
    let runs = reduceSubagentRuns([], {
      type: "subagent_start",
      id: "call_1",
      subagentType: "code-review",
      description: "Review diff",
      prompt: "Check the PR",
    })
    expect(runs).toHaveLength(1)
    expect(runs[0]?.status).toBe("running")

    runs = reduceSubagentRuns(runs, {
      type: "subagent_delta",
      id: "call_1",
      content: "Looks good",
    })
    expect(runs[0]?.response).toBe("Looks good")

    runs = reduceSubagentRuns(runs, { type: "subagent_done", id: "call_1", status: "done" })
    expect(runs[0]?.status).toBe("done")
  })

  it("accumulates subagent runs across agentic rounds within the same turn", () => {
    let runs = reduceSubagentRuns([], {
      type: "subagent_start",
      id: "call_1",
      subagentType: "explore",
      description: "Scan",
      prompt: "Find files",
    })
    runs = reduceSubagentRuns(runs, { type: "subagent_done", id: "call_1", status: "done" })
    runs = reduceSubagentRuns(runs, {
      type: "subagent_start",
      id: "call_2",
      subagentType: "code-review",
      description: "Review",
      prompt: "Check diff",
    })
    expect(runs).toHaveLength(2)
    expect(runs[0]?.id).toBe("call_1")
    expect(runs[0]?.status).toBe("done")
    expect(runs[1]?.id).toBe("call_2")
    expect(runs[1]?.status).toBe("running")
  })

  it("marks error state from subagent_error", () => {
    const runs = reduceSubagentRuns(
      [
        {
          id: "call_2",
          subagentType: "explore",
          description: "Scan",
          prompt: "Find files",
          status: "running",
          response: "",
        },
      ],
      { type: "subagent_error", id: "call_2", message: "Permission denied" },
    )
    expect(runs[0]?.status).toBe("error")
    expect(runs[0]?.errorMessage).toBe("Permission denied")
  })
})
