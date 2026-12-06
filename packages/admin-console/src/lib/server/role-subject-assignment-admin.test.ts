import { describe, expect, it } from "bun:test"
import {
  adminRoleWouldLoseLastAssignment,
  isSeededAdminRole,
  planSubjectAssignments,
  userIsAssignable,
} from "./role-subject-assignment-admin"

describe("planSubjectAssignments", () => {
  it("inserts new subjects, reactivates revoked ones, revokes removed ones and keeps the rest", () => {
    const existing = [
      { id: "r1", subjectId: "keep", status: "active" as const },
      { id: "r2", subjectId: "drop", status: "active" as const },
      { id: "r3", subjectId: "back", status: "revoked" as const },
      { id: "r4", subjectId: "gone", status: "revoked" as const },
    ]
    expect(planSubjectAssignments(existing, ["keep", "back", "new", "new"])).toEqual({
      insert: ["new"],
      reactivate: ["r3"],
      revoke: ["r2"],
      unchanged: ["keep"],
      activeAfter: ["keep", "back", "new"],
    })
  })

  it("leaves suspended rows alone when kept and revokes them when removed", () => {
    const existing = [
      { id: "s1", subjectId: "held", status: "suspended" as const },
      { id: "s2", subjectId: "dropped", status: "suspended" as const },
    ]
    const plan = planSubjectAssignments(existing, ["held"])
    expect(plan.insert).toEqual([])
    expect(plan.reactivate).toEqual([])
    expect(plan.revoke).toEqual(["s2"])
    expect(plan.activeAfter).toEqual([])
  })

  it("does not mutate its inputs", () => {
    const existing = [{ id: "r1", subjectId: "a", status: "active" as const }]
    const desired = ["b"]
    planSubjectAssignments(existing, desired)
    expect(existing).toEqual([{ id: "r1", subjectId: "a", status: "active" }])
    expect(desired).toEqual(["b"])
  })
})

describe("userIsAssignable", () => {
  const base = { enabled: true, suspendedAt: null, idpUserId: "local:bea@corp.example", authSource: "local" }

  it("accepts an enabled human account", () => {
    expect(userIsAssignable(base)).toBe(true)
  })

  it.each([
    ["disabled", { enabled: false }],
    ["suspended", { suspendedAt: new Date() }],
    ["integration", { idpUserId: "integration:ci" }],
    ["service", { idpUserId: "service:evaluations", authSource: "service" }],
    ["blank subject", { idpUserId: "  " }],
  ])("rejects a %s account", (_label, overrides) => {
    expect(userIsAssignable({ ...base, ...overrides })).toBe(false)
  })
})

describe("isSeededAdminRole", () => {
  it("is only the built-in Admin role", () => {
    expect(isSeededAdminRole({ isSystem: true, name: "Global Administrator" })).toBe(true)
    expect(isSeededAdminRole({ isSystem: false, name: "Global Administrator" })).toBe(false)
    expect(isSeededAdminRole({ isSystem: true, name: "Developer" })).toBe(false)
  })
})

describe("adminRoleWouldLoseLastAssignment", () => {
  const admin = { isSystem: true, name: "Global Administrator" }

  it("blocks emptying the seeded Admin role's assignments", () => {
    expect(adminRoleWouldLoseLastAssignment(admin, ["s1"], [])).toBe(true)
  })

  it("allows keeping or replacing assignments, and ignores other roles", () => {
    expect(adminRoleWouldLoseLastAssignment(admin, ["s1"], ["s2"])).toBe(false)
    expect(adminRoleWouldLoseLastAssignment(admin, [], [])).toBe(false)
    expect(adminRoleWouldLoseLastAssignment({ isSystem: false, name: "Ops" }, ["s1"], [])).toBe(false)
  })
})
