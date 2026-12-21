import { describe, expect, it } from "bun:test"
import { COMMUNITY_EDITION_LIMITS, communityLimitsSentence, communityLimitsSummary } from "./edition-limits"

describe("Community edition limits", () => {
  it("holds the owner's numbers", () => {
    expect(COMMUNITY_EDITION_LIMITS).toEqual({ models: 3, customPersonas: 2, policies: 5 })
  })

  it("states every limit in plain words", () => {
    expect(communityLimitsSummary()).toBe(
      "up to 3 models, the built-in personas plus 2 custom personas, and up to 5 policies",
    )
    expect(communityLimitsSentence()).toBe(
      "Community includes up to 3 models, the built-in personas plus 2 custom personas, and up to 5 policies. Enterprise has no limit on any of them.",
    )
  })
})
