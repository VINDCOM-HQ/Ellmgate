import { describe, expect, it } from "bun:test"
import { normaliseDomainDraft, withDomain, withoutDomain } from "./domain-list"

describe("domain list editing", () => {
  it("trims and lower-cases a typed domain", () => {
    expect(normaliseDomainDraft("  Docs.Example.COM ")).toBe("docs.example.com")
  })

  it("adds a new domain to a new list without changing the old one", () => {
    const before = ["example.com"]
    const after = withDomain(before, " Example.org ")
    expect(after).toEqual(["example.com", "example.org"])
    expect(before).toEqual(["example.com"])
  })

  it("returns the same list for a blank or repeated domain", () => {
    const before = ["example.com"]
    expect(withDomain(before, "   ")).toBe(before)
    expect(withDomain(before, "EXAMPLE.com")).toBe(before)
  })

  it("removes a domain into a new list", () => {
    const before = ["a.example", "b.example"]
    expect(withoutDomain(before, "a.example")).toEqual(["b.example"])
    expect(before).toEqual(["a.example", "b.example"])
  })
})
