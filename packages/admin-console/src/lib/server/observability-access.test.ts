import { describe, expect, it } from "bun:test"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"
import {
  canViewObservabilityContent,
  decideObservabilityEvidenceAccess,
  decideObservabilityScope,
  presentAuditRows,
  projectAuditDetailsForMetadata,
} from "./observability-access"

const perms = (flags: Record<string, boolean>, departmentScopeId: string | null = null) => ({
  flags,
  departmentScopeId,
})

describe("decideObservabilityScope with conflicting department scopes", () => {
  it("denies a department-scoped viewer whose roles carry different scopes", () => {
    expect(
      decideObservabilityScope({
        flags: { view_department_usage: true, view_observability_dashboards: true },
        departmentScopeId: null,
        departmentScopeConflict: true,
      }),
    ).toEqual({ kind: "denied", reason: "department_scope_conflict" })
  })

  it("still lets an enterprise-wide viewer through", () => {
    expect(
      decideObservabilityScope({
        flags: { view_all_usage: true },
        departmentScopeId: null,
        departmentScopeConflict: true,
      }),
    ).toEqual({ kind: "enterprise" })
  })
})

describe("decideObservabilityScope", () => {
  it("gives admins and view_all_usage enterprise-wide scope", () => {
    expect(decideObservabilityScope(perms({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS }, "dept-1"))).toEqual({
      kind: "enterprise",
    })
    expect(decideObservabilityScope(perms({ view_all_usage: true }))).toEqual({ kind: "enterprise" })
    expect(decideObservabilityScope(perms({ manage_departments: true }))).toEqual({ kind: "enterprise" })
  })

  it("gives an unscoped Ops Viewer enterprise-wide metadata", () => {
    const opsViewer = perms({ view_operational_logs: true, view_observability_dashboards: true })
    expect(decideObservabilityScope(opsViewer)).toEqual({ kind: "enterprise" })
    expect(canViewObservabilityContent(opsViewer)).toBe(false)
  })

  it("confines department usage viewers to their department", () => {
    expect(decideObservabilityScope(perms({ view_department_usage: true }, "dept-1"))).toEqual({
      kind: "department",
      departmentId: "dept-1",
    })
  })

  it("confines a dashboards viewer whose role carries a department scope", () => {
    expect(decideObservabilityScope(perms({ view_observability_dashboards: true }, "dept-2"))).toEqual({
      kind: "department",
      departmentId: "dept-2",
    })
  })

  it("denies department viewers without a configured scope", () => {
    expect(decideObservabilityScope(perms({ view_department_usage: true })).kind).toBe("denied")
  })

  it("gives an unscoped department usage viewer with metadata permissions enterprise metadata", () => {
    expect(
      decideObservabilityScope(perms({ view_department_usage: true, view_observability_dashboards: true })).kind,
    ).toBe("enterprise")
    expect(decideObservabilityScope(perms({ view_department_usage: true, view_operational_logs: true })).kind).toBe(
      "enterprise",
    )
  })

  it("denies callers with no observability permission", () => {
    expect(decideObservabilityScope(perms({ use_agent: true })).kind).toBe("denied")
  })

  it("grants content only to view_observability_content, never to the Global Administrator", () => {
    expect(canViewObservabilityContent(perms({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS }))).toBe(false)
    expect(canViewObservabilityContent(perms({ view_observability_content: true }))).toBe(true)
    expect(canViewObservabilityContent(perms({ view_all_usage: true }))).toBe(false)
  })
})

describe("projectAuditDetailsForMetadata", () => {
  it("keeps metadata keys and drops content-bearing keys", () => {
    const projected = projectAuditDetailsForMetadata({
      sessionId: "s-1",
      llmToolCallCount: 2,
      prompt: "secret prompt text",
      errorMessage: "upstream echoed user content",
      eventDetails: { sessionId: "s-1", command: "cat /etc/passwd" },
    })
    expect(projected).toEqual({ sessionId: "s-1", llmToolCallCount: 2, eventDetails: { sessionId: "s-1" } })
  })

  it("returns null for non-object details", () => {
    expect(projectAuditDetailsForMetadata(null)).toBeNull()
    expect(projectAuditDetailsForMetadata(["x"])).toBeNull()
  })
})

describe("decideObservabilityEvidenceAccess", () => {
  it("gives logs only to admins and view_operational_logs holders", () => {
    expect(decideObservabilityEvidenceAccess(perms({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS }), false).canViewLogs).toBe(
      true,
    )
    expect(decideObservabilityEvidenceAccess(perms({ view_operational_logs: true }), false).canViewLogs).toBe(true)
    expect(decideObservabilityEvidenceAccess(perms({ view_observability_dashboards: true }), true).canViewLogs).toBe(
      false,
    )
  })

  it("gives full audit only with view_audit_trail (or admin) and the audit-trail licence", () => {
    expect(decideObservabilityEvidenceAccess(perms({ view_audit_trail: true }), true).canViewFullAudit).toBe(true)
    expect(
      decideObservabilityEvidenceAccess(perms({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS }), true).canViewFullAudit,
    ).toBe(true)
    expect(decideObservabilityEvidenceAccess(perms({ view_audit_trail: true }), false).canViewFullAudit).toBe(false)
    expect(
      decideObservabilityEvidenceAccess(perms({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS }), false).canViewFullAudit,
    ).toBe(false)
    expect(decideObservabilityEvidenceAccess(perms({ view_observability_content: true }), true).canViewFullAudit).toBe(
      false,
    )
  })
})

describe("presentAuditRows", () => {
  const row = { id: "a-1", ipAddress: "198.51.100.1", details: { status: "ok", userAgent: "ua", body: "x" } }

  it("strips IP address and non-metadata details when not fully authorised", () => {
    expect(presentAuditRows([row], false)).toEqual([{ id: "a-1", ipAddress: null, details: { status: "ok" } }])
  })

  it("returns rows unchanged when fully authorised", () => {
    expect(presentAuditRows([row], true)).toEqual([row])
  })
})
