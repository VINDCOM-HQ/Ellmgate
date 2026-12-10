import { describe, expect, it } from "bun:test"
import type { ToolCallProgress } from "@ellmgate-ai/sdk"
import { toolStateFailure, toolStateInput, toolStateMetadata, toolStateOutput, toolStateTitle } from "./tool-state"

const queued: ToolCallProgress = { status: "queued", input: {}, rawInput: "" }
const running: ToolCallProgress = {
  status: "running",
  input: { a: 1 },
  title: "r",
  startedAt: "2026-11-17T01:30:00.000Z",
}
const succeeded: ToolCallProgress = {
  status: "succeeded",
  input: {},
  output: "done",
  title: "t",
  metadata: { kind: "question", answers: [["a"]] },
  startedAt: "2026-11-17T01:30:00.000Z",
  endedAt: "2026-11-17T01:30:01.000Z",
}
const failed: ToolCallProgress = {
  status: "failed",
  input: {},
  errorMessage: "boom",
  failure: "error",
  metadata: { kind: "shell", output: "", exitCode: 7, description: "", cwd: "/w" },
  startedAt: "2026-11-17T01:30:00.000Z",
  endedAt: "2026-11-17T01:30:01.000Z",
}

describe("toolStateMetadata", () => {
  it("returns undefined when there is no progress", () => {
    expect(toolStateMetadata(undefined)).toBeUndefined()
  })

  it("returns undefined for a queued call", () => {
    expect(toolStateMetadata(queued)).toBeUndefined()
  })

  it("returns the typed metadata of succeeded and failed calls", () => {
    expect(toolStateMetadata(succeeded)).toEqual({ kind: "question", answers: [["a"]] })
    expect(toolStateMetadata(failed)?.kind).toBe("shell")
  })

  it("returns undefined for a running call, which carries no metadata", () => {
    expect(toolStateMetadata(running)).toBeUndefined()
  })
})

describe("toolStateOutput", () => {
  it("returns the output only for a succeeded call", () => {
    expect(toolStateOutput(undefined)).toBeUndefined()
    expect(toolStateOutput(succeeded)).toBe("done")
    expect(toolStateOutput(queued)).toBeUndefined()
    expect(toolStateOutput(running)).toBeUndefined()
    expect(toolStateOutput(failed)).toBeUndefined()
  })
})

describe("tool call progress fields", () => {
  it("reads the input, failure text and title by status", () => {
    expect(toolStateInput(running)).toEqual({ a: 1 })
    expect(toolStateInput(undefined)).toEqual({})
    expect(toolStateFailure(failed)).toEqual({ message: "boom", failure: "error" })
    expect(toolStateFailure(succeeded)).toBeUndefined()
    expect(toolStateTitle(succeeded)).toBe("t")
    expect(toolStateTitle(running)).toBe("r")
    expect(toolStateTitle(queued)).toBeUndefined()
  })

  it("passes the refusal source and policy detail through for a refused call", () => {
    const refused: ToolCallProgress = {
      ...failed,
      errorMessage: "Blocked by your organisation's policy.",
      failure: "policy_denied",
      refusalSource: "organisation",
      policyDetail: "Web access to example.test is not allowed.",
    }
    expect(toolStateFailure(refused)).toEqual({
      message: "Blocked by your organisation's policy.",
      failure: "policy_denied",
      refusalSource: "organisation",
      policyDetail: "Web access to example.test is not allowed.",
    })
    const rejected: ToolCallProgress = { ...failed, failure: "permission_rejected", feedback: "use B" }
    expect(toolStateFailure(rejected)).toEqual({ message: "boom", failure: "permission_rejected", feedback: "use B" })
  })
})
