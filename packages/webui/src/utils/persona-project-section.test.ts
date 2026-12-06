import { describe, expect, it } from "bun:test"
import { personaProjectSectionForAgent } from "./persona-project-section"

describe("personaProjectSectionForAgent", () => {
  it("uses curated title for code-review", () => {
    const labels = personaProjectSectionForAgent("code-review", [{ name: "code-review" }])
    expect(labels.title).toBe("Reviews")
    expect(labels.newItemLabel).toContain("review")
  })

  it("uses agent name for unknown personas", () => {
    const labels = personaProjectSectionForAgent("Custom Agent", [{ name: "Custom Agent" }])
    expect(labels.title).toBe("Custom Agent projects")
    expect(labels.newItemLabel).toBe("New Custom Agent")
  })

  it("falls back when no agent", () => {
    const labels = personaProjectSectionForAgent(null, [{ name: "build" }])
    expect(labels.title).toBe("Projects")
  })
})
