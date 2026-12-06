import { describe, expect, it } from "bun:test"

import { userMessageContentOverflows } from "./user-message-collapse"

describe("userMessageContentOverflows", () => {
  it("returns false when expanded", () => {
    expect(userMessageContentOverflows(500, 80, true)).toBe(false)
  })

  it("returns true when scroll height exceeds visible area", () => {
    expect(userMessageContentOverflows(500, 80, false)).toBe(true)
  })

  it("returns false when content fits", () => {
    expect(userMessageContentOverflows(72, 80, false)).toBe(false)
  })
})
