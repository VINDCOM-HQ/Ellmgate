import { describe, expect, it } from "bun:test"
import { isForcedDarkPath } from "./theme-forced-dark"

describe("isForcedDarkPath", () => {
  it("forces dark on login and setup shells", () => {
    expect(isForcedDarkPath("/login")).toBe(true)
    expect(isForcedDarkPath("/login/")).toBe(true)
    expect(isForcedDarkPath("/setup")).toBe(true)
    expect(isForcedDarkPath("/setup/")).toBe(true)
  })

  it("does not force dark on authenticated console paths", () => {
    expect(isForcedDarkPath("/")).toBe(false)
    expect(isForcedDarkPath("/wiki")).toBe(false)
    expect(isForcedDarkPath("/settings")).toBe(false)
    expect(isForcedDarkPath("/auth/callback")).toBe(false)
  })
})
