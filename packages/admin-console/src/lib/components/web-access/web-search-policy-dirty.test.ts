import { describe, expect, test } from "bun:test"
import { isPolicyDirty, withSavedAllowedDomains } from "./web-search-policy-dirty"
import type { WebSearchPolicyForm } from "./web-search-policy-form"

const saved: WebSearchPolicyForm = {
  mode: "blocklist",
  blockedDomains: ["example.com", "bad.test"],
  blockedCategories: ["gambling", "adult"],
  allowedDomains: ["docs.example.com"],
  enabled: true,
  enforcement: "enforce",
  recordSearchTerms: false,
  allowLocalServices: true,
}

describe("web search policy unsaved changes", () => {
  test("an unchanged policy is clean", () => {
    expect(isPolicyDirty({ ...saved }, saved)).toBe(false)
  })

  test("adding a blocked domain makes the policy dirty", () => {
    const edited = { ...saved, blockedDomains: [...saved.blockedDomains, "new.test"] }
    expect(isPolicyDirty(edited, saved)).toBe(true)
  })

  test("adding an allowed domain makes the policy dirty", () => {
    const edited = { ...saved, allowedDomains: [...saved.allowedDomains, "wiki.test"] }
    expect(isPolicyDirty(edited, saved)).toBe(true)
  })

  test("adding then removing a domain returns to clean", () => {
    const added = { ...saved, blockedDomains: [...saved.blockedDomains, "new.test"] }
    const removed = { ...added, blockedDomains: added.blockedDomains.filter((d) => d !== "new.test") }
    expect(isPolicyDirty(removed, saved)).toBe(false)
  })

  test("removing a domain makes the policy dirty", () => {
    const edited = { ...saved, blockedDomains: saved.blockedDomains.filter((d) => d !== "bad.test") }
    expect(isPolicyDirty(edited, saved)).toBe(true)
  })

  test("list order does not count as a change", () => {
    const reordered = {
      ...saved,
      blockedDomains: [...saved.blockedDomains].reverse(),
      blockedCategories: [...saved.blockedCategories].reverse(),
    }
    expect(isPolicyDirty(reordered, saved)).toBe(false)
  })

  test("swapping one domain for another of the same count is dirty", () => {
    const edited = { ...saved, blockedDomains: ["example.com", "other.test"] }
    expect(isPolicyDirty(edited, saved)).toBe(true)
  })

  test("changing a category or a setting makes the policy dirty", () => {
    expect(isPolicyDirty({ ...saved, blockedCategories: ["gambling"] }, saved)).toBe(true)
    expect(isPolicyDirty({ ...saved, mode: "allowlist" }, saved)).toBe(true)
    expect(isPolicyDirty({ ...saved, enabled: false }, saved)).toBe(true)
    expect(isPolicyDirty({ ...saved, enforcement: "observe" }, saved)).toBe(true)
    expect(isPolicyDirty({ ...saved, recordSearchTerms: true }, saved)).toBe(true)
    expect(isPolicyDirty({ ...saved, allowLocalServices: false }, saved)).toBe(true)
  })

  test("saving resets the baseline so the policy is clean again", () => {
    const edited = { ...saved, blockedDomains: [...saved.blockedDomains, "new.test"] }
    expect(isPolicyDirty(edited, saved)).toBe(true)
    const newBaseline = { ...edited }
    expect(isPolicyDirty(edited, newBaseline)).toBe(false)
  })

  test("an allowed domain saved elsewhere moves into the baseline without clearing other edits", () => {
    const edited = {
      ...saved,
      blockedDomains: [...saved.blockedDomains, "new.test"],
      allowedDomains: [...saved.allowedDomains, "wiki.test"],
    }
    const baseline = withSavedAllowedDomains(saved, edited.allowedDomains)
    expect(baseline.allowedDomains).not.toBe(edited.allowedDomains)
    expect(saved.allowedDomains).toEqual(["docs.example.com"])
    expect(isPolicyDirty(edited, baseline)).toBe(true)
    expect(isPolicyDirty({ ...edited, blockedDomains: saved.blockedDomains }, baseline)).toBe(false)
  })
})
