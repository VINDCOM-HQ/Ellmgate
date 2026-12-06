import { describe, expect, it } from "bun:test"
import { AgentsMdViews } from "./agents-md-views"

const TEMPLATE_ID = "0193f0c8-0000-7000-8000-000000000001"
const USER_ID = "0193f0c8-0000-7000-8000-000000000002"

describe("AgentsMdViews", () => {
  it("accepts the effective template view and rejects an unknown source", () => {
    const view = {
      user: { id: USER_ID, displayName: "Ada", email: "ada@example.com" },
      matchedRoles: [],
      groupsTested: [],
      effective: { templateId: TEMPLATE_ID, name: "Base", sha256: "a".repeat(64), bytes: 12, source: "default" },
    }
    expect(AgentsMdViews.Effective.safeParse(view).success).toBe(true)
    expect(
      AgentsMdViews.Effective.safeParse({ ...view, effective: { ...view.effective, source: "legacy" } }).success,
    ).toBe(false)
  })

  it("rejects an assignments view that is missing its default", () => {
    expect(AgentsMdViews.Assignments.safeParse({ users: [], roles: [] }).success).toBe(false)
    expect(AgentsMdViews.Assignments.safeParse({ users: [], roles: [], defaultTemplateId: null }).success).toBe(true)
  })

  it("rejects a template detail without content", () => {
    expect(
      AgentsMdViews.TemplateDetail.safeParse({ id: TEMPLATE_ID, name: "a", description: "", isDefault: false })
        .success,
    ).toBe(false)
  })
})
