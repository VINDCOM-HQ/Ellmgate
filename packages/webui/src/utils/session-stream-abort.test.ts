import { describe, expect, it } from "bun:test"

import { shouldAbortStreamOnSessionChange } from "./session-stream-abort"

describe("shouldAbortStreamOnSessionChange", () => {
  it("does not abort when selecting the first session after create-and-send", () => {
    expect(shouldAbortStreamOnSessionChange(null, "session-a")).toBe(false)
  })

  it("does not abort when the session id is unchanged", () => {
    expect(shouldAbortStreamOnSessionChange("session-a", "session-a")).toBe(false)
  })

  it("aborts when switching between two sessions", () => {
    expect(shouldAbortStreamOnSessionChange("session-a", "session-b")).toBe(true)
  })

  it("aborts when clearing the selected session", () => {
    expect(shouldAbortStreamOnSessionChange("session-a", null)).toBe(true)
  })
})
