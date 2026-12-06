import { describe, expect, it } from "bun:test"
import {
  assignableUsers,
  modelsForRole,
  policiesForRole,
  policyTypeLabel,
  reconcileAssignees,
  searchUsers,
  type DirectoryUser,
} from "./role-form-lookups"

const ROLE = "c1000000-0000-4000-8000-000000000001"
const OTHER = "c2000000-0000-4000-8000-000000000002"

describe("policiesForRole", () => {
  const policies = [
    { id: "p1", name: "Scoped", type: "tool", roleIds: [ROLE], enabled: true },
    { id: "p2", name: "Everyone", type: "tool_permission", roleIds: [], enabled: true },
    { id: "p3", name: "Other role", type: "tool_permission", roleIds: [OTHER], enabled: true },
    { id: "p4", name: "Disabled", type: "tool_permission", roleIds: [ROLE], enabled: false },
    { id: "p5", name: "One user", type: "tool", roleIds: [], userIds: [OTHER], enabled: true },
  ]

  it("splits enabled policies into those scoped to the role and those that apply to everyone", () => {
    const result = policiesForRole(policies, ROLE)
    expect(result.scoped.map((policy) => policy.id)).toEqual(["p1"])
    expect(result.everyone.map((policy) => policy.id)).toEqual(["p2"])
  })

  it("does not mutate the input", () => {
    const copy = structuredClone(policies)
    policiesForRole(policies, ROLE)
    expect(policies).toEqual(copy)
  })
})

describe("modelsForRole", () => {
  it("lists enabled models open to everyone or to this role, sorted by model ID", () => {
    const models = [
      { id: "m1", modelId: "zeta", providerId: "openai", enabled: true, allowedRoleIds: [] },
      { id: "m2", modelId: "alpha", providerId: "anthropic", enabled: true, allowedRoleIds: [ROLE] },
      { id: "m3", modelId: "beta", enabled: true, allowedRoleIds: [OTHER] },
      { id: "m4", modelId: "gamma", enabled: false, allowedRoleIds: [] },
    ]
    expect(modelsForRole(models, ROLE)).toEqual([
      { id: "m2", modelId: "alpha", providerId: "anthropic" },
      { id: "m1", modelId: "zeta", providerId: "openai" },
    ])
  })
})

describe("policyTypeLabel", () => {
  it("uses the policy page labels and falls back to a readable type", () => {
    expect(policyTypeLabel("tool")).toBe("Tool Access")
    expect(policyTypeLabel("tool_permission")).toBe("tool permission")
  })
})

describe("assignableUsers", () => {
  const users: DirectoryUser[] = [
    { id: "u1", displayName: "Bea", email: "bea@corp.example", accountKind: "human", enabled: true },
    { id: "u2", displayName: "Ci bot", email: "ci@corp.example", accountKind: "integration", enabled: true },
    { id: "u3", displayName: "Al", email: "al@corp.example", accountKind: "human", enabled: false },
    { id: "u4", displayName: "Abe", email: "abe@corp.example", enabled: true },
    { id: "u5", displayName: "Sus", email: "sus@corp.example", enabled: true, suspendedAt: "2026-10-01T00:00:00Z" },
  ]

  it("hides integration, disabled and suspended accounts, sorted by name", () => {
    expect(assignableUsers(users).map((user) => user.id)).toEqual(["u4", "u1"])
  })
})

describe("searchUsers", () => {
  const users: DirectoryUser[] = [
    { id: "u1", displayName: "Bea Smith", email: "bea@corp.example" },
    { id: "u2", displayName: "Abe Jones", email: "abe@corp.example" },
  ]

  it("matches display name or email, case-insensitively", () => {
    expect(searchUsers(users, "SMITH").map((user) => user.id)).toEqual(["u1"])
    expect(searchUsers(users, "abe@").map((user) => user.id)).toEqual(["u2"])
    expect(searchUsers(users, "  ").map((user) => user.id)).toEqual(["u1", "u2"])
  })
})

describe("reconcileAssignees", () => {
  it("keeps assignees that can still be assigned and counts the ones a save would drop", () => {
    const assignable: DirectoryUser[] = [{ id: "u1", displayName: "Bea", email: "bea@corp.example" }]
    expect(reconcileAssignees([{ id: "u1" }, { id: "u9" }], assignable, 2)).toEqual({
      userIds: ["u1"],
      droppedCount: 3,
    })
    expect(reconcileAssignees([], assignable, 0)).toEqual({ userIds: [], droppedCount: 0 })
  })
})
