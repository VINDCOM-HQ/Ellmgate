import { describe, expect, it } from "bun:test"
import { assistantPrepareStep, MAX_TOOL_STEPS } from "./assistant-engine"

describe("assistant engine", () => {
  it("keeps tool loop bounded to five steps", () => {
    expect(MAX_TOOL_STEPS).toBe(5)
  })

  it("reserves the last step for the written answer", () => {
    expect(assistantPrepareStep(0)).toBeUndefined()
    expect(assistantPrepareStep(MAX_TOOL_STEPS - 2)).toBeUndefined()
    expect(assistantPrepareStep(MAX_TOOL_STEPS - 1)).toEqual({ toolChoice: "none" })
  })
})
