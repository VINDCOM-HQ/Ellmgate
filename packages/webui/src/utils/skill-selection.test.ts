import { describe, expect, it } from "bun:test"
import { extractSkillSelections } from "./skill-selection"

const KNOWN = ["review", "test-plan", "bug-triage", "security-review"]

describe("extractSkillSelections", () => {
  it("returns the input unchanged when there is no leading slash token", () => {
    const r = extractSkillSelections("please review this code", KNOWN)
    expect(r.skillNames).toEqual([])
    expect(r.text).toBe("please review this code")
  })

  it("extracts an inline leading skill and keeps the rest of the line as text", () => {
    const r = extractSkillSelections("/review check the auth module", KNOWN)
    expect(r.skillNames).toEqual(["review"])
    expect(r.text).toBe("check the auth module")
  })

  it("extracts stacked full-line skill tokens and keeps trailing prompt", () => {
    const r = extractSkillSelections("/review\n/test-plan\nlook at sessions.rs", KNOWN)
    expect(r.skillNames).toEqual(["review", "test-plan"])
    expect(r.text).toBe("look at sessions.rs")
  })

  it("matches case-insensitively but returns the canonical configured name", () => {
    const r = extractSkillSelections("/Review check it", KNOWN)
    expect(r.skillNames).toEqual(["review"])
    expect(r.text).toBe("check it")
  })

  it("dedupes a skill activated more than once", () => {
    const r = extractSkillSelections("/review\n/review\nhello", KNOWN)
    expect(r.skillNames).toEqual(["review"])
    expect(r.text).toBe("hello")
  })

  it("leaves an unknown slash token untouched (may be a command)", () => {
    const r = extractSkillSelections("/deploy-check run it", KNOWN)
    expect(r.skillNames).toEqual([])
    expect(r.text).toBe("/deploy-check run it")
  })

  it("does not treat a slash inside prose as a selection", () => {
    const r = extractSkillSelections("compare a/b and /review later", KNOWN)
    expect(r.skillNames).toEqual([])
    expect(r.text).toBe("compare a/b and /review later")
  })

  it("activates a skill with no following prompt (text becomes empty)", () => {
    const r = extractSkillSelections("/review", KNOWN)
    expect(r.skillNames).toEqual(["review"])
    expect(r.text).toBe("")
  })

  it("handles hyphenated multi-word skill names", () => {
    const r = extractSkillSelections("/security-review audit the gateway", KNOWN)
    expect(r.skillNames).toEqual(["security-review"])
    expect(r.text).toBe("audit the gateway")
  })
})
