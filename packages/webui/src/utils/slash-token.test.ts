import { describe, expect, it } from "bun:test"
import { slashTokenAtCaret } from "./slash-token"

describe("slashTokenAtCaret", () => {
  it("is active right after typing '/' at the start", () => {
    const r = slashTokenAtCaret("/", 1)
    expect(r.active).toBe(true)
    expect(r.query).toBe("")
    expect(r.start).toBe(0)
    expect(r.end).toBe(1)
  })

  it("captures the partial name as the caret advances", () => {
    const r = slashTokenAtCaret("/rev", 4)
    expect(r.active).toBe(true)
    expect(r.query).toBe("rev")
    expect(r.start).toBe(0)
  })

  it("is inactive once a space follows the token", () => {
    const r = slashTokenAtCaret("/review ", 8)
    expect(r.active).toBe(false)
  })

  it("does not trigger on a slash mid-prose", () => {
    const r = slashTokenAtCaret("compare a/b", 11)
    expect(r.active).toBe(false)
  })

  it("triggers at the start of a later line", () => {
    const text = "first line\n/rev"
    const r = slashTokenAtCaret(text, text.length)
    expect(r.active).toBe(true)
    expect(r.query).toBe("rev")
    expect(r.start).toBe("first line\n".length)
  })

  it("handles hyphens in the partial name", () => {
    const r = slashTokenAtCaret("/security-rev", 13)
    expect(r.active).toBe(true)
    expect(r.query).toBe("security-rev")
  })

  it("is inactive when the caret sits before the slash", () => {
    const r = slashTokenAtCaret("/review", 0)
    expect(r.active).toBe(false)
  })

  it("clamps an out-of-range caret", () => {
    const r = slashTokenAtCaret("/rev", 999)
    expect(r.active).toBe(true)
    expect(r.query).toBe("rev")
  })
})
