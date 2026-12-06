import { describe, expect, it } from "bun:test"
import { ManagedCommand } from "./managed-command"

const STORED: ManagedCommand.Info = {
  id: "8f0c2f0e-5f5d-4b8e-9d55-0d9d2b6c1a01",
  tenantId: "1b7c6a52-3a8e-4a35-9a8f-6a4f0c7e2b02",
  name: "review",
  template: "Review $ARGUMENTS",
  createdAt: "2026-11-14T00:00:00.000Z",
  updatedAt: "2026-11-14T00:00:00.000Z",
}

describe("ManagedCommand.toManaged", () => {
  it("keeps the name apart from the pushed config", () => {
    expect(ManagedCommand.toManaged(STORED)).toEqual({ name: "review", config: { template: "Review $ARGUMENTS" } })
  })

  it("drops empty text fields but keeps a false subtask", () => {
    const { config } = ManagedCommand.toManaged({ ...STORED, description: "", agent: "", model: "", subtask: false })
    expect(config).toEqual({ template: "Review $ARGUMENTS", subtask: false })
    expect(Object.keys(config)).toEqual(["template", "subtask"])
  })

  it("carries every filled field", () => {
    const { config } = ManagedCommand.toManaged({
      ...STORED,
      description: "Code review",
      agent: "reviewer",
      model: "claude-sonnet",
      subtask: true,
    })
    expect(config).toEqual({
      template: "Review $ARGUMENTS",
      description: "Code review",
      agent: "reviewer",
      model: "claude-sonnet",
      subtask: true,
    })
  })
})

describe("ManagedCommand limits", () => {
  it("applies authoring limits to create but not to the managed config", () => {
    const long = "x".repeat(600)
    expect(ManagedCommand.Create.safeParse({ name: "n", template: "t", description: long }).success).toBe(false)
    expect(ManagedCommand.Managed.safeParse({ template: "t", description: long }).success).toBe(true)
    expect(ManagedCommand.Update.safeParse({}).success).toBe(true)
  })
})
