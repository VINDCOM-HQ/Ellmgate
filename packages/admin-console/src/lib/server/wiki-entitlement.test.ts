import { describe, expect, it } from "bun:test"
import { wikiFeatureAllowed } from "./wiki-entitlement"

describe("wikiFeatureAllowed", () => {
  it("is false when hiveMind is missing or false", () => {
    expect(wikiFeatureAllowed({})).toBe(false)
    expect(wikiFeatureAllowed({ hiveMind: false })).toBe(false)
    expect(wikiFeatureAllowed({ advisor: true })).toBe(false)
  })

  it("is true when hiveMind is granted", () => {
    expect(wikiFeatureAllowed({ hiveMind: true })).toBe(true)
  })
})
