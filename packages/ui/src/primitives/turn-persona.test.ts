import { describe, expect, it } from "bun:test"
import { turnPersonaLabel } from "./turn-persona"

describe("turn persona label", () => {
  it("uses the recorded built-in or custom name and falls back for an unattributed reply", () => {
    expect(["build", "plan", "API Reviewer", "Research", "", undefined].map(turnPersonaLabel)).toEqual([
      "Build Agent", "Plan Agent", "API Reviewer", "Research", "Assistant", "Assistant",
    ])
  })
})
