import { describe, expect, it } from "bun:test"
import { MAX_TOOL_STEPS } from "./assistant-engine"

describe("assistant engine", () => {
  it("keeps tool loop bounded to five steps", () => {
    expect(MAX_TOOL_STEPS).toBe(5)
  })
})
