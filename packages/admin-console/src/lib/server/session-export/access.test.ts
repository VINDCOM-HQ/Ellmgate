import { describe, expect, it } from "bun:test"
import { SessionExport } from "@vindcom/platform-core/schemas/session-export"
import {
  canAccessExport,
  exportAuthority,
  gatewayDeleteVerdict,
  departmentAncestryFromPath,
  parseExportId,
  type ExportAction,
  type ExportActor,
  type ExportGrant,
  type ExportRecord,
} from "./access"

const NOW = new Date("2026-10-08T00:00:00Z")
const OWNER = "00000000-0000-4000-8000-00000000000a"
const ALICE = "00000000-0000-4000-8000-00000000000b"
const MALLORY = "00000000-0000-4000-8000-00000000000c"
const ROLE_ENG = "00000000-0000-4000-8000-0000000000e1"
const ROLE_SUPPORT = "00000000-0000-4000-8000-0000000000e2"
const DEPT_ROOT = "00000000-0000-4000-8000-0000000000d1"
const DEPT_CHILD = "00000000-0000-4000-8000-0000000000d2"
const POLICY = { ...SessionExport.DEFAULT_POLICY, supportRoleIds: [ROLE_SUPPORT] }

function actor(overrides: Partial<ExportActor> = {}): ExportActor {
  return {
    tenantId: "t",
    userId: MALLORY,
    email: "m@example.test",
    isAdmin: false,
    roleIds: [],
    departmentId: null,
    departmentAncestry: [],
    ...overrides,
  }
}

function record(overrides: Partial<ExportRecord> = {}): ExportRecord {
  return {
    ownerUserId: OWNER,
    purpose: "colleague",
    expiresAt: new Date(NOW.getTime() + 86_400_000),
    revokedAt: null,
    legalHold: false,
    ...overrides,
  }
}

function grant(overrides: Partial<ExportGrant>): ExportGrant {
  return { subjectType: "user", subjectId: ALICE, includeSubDepartments: false, access: "view", ...overrides }
}

function allowed(
  who: ExportActor,
  action: ExportAction,
  grants: ExportGrant[] = [],
  rec: ExportRecord = record(),
  policy = POLICY,
) {
  return canAccessExport(who, rec, grants, action, policy, NOW).allowed
}

const READ_ACTIONS: ExportAction[] = ["view", "read_content"]

describe("canAccessExport grant matrix", () => {
  it("lets the owner do everything except legal hold", () => {
    const owner = actor({ userId: OWNER })
    for (const action of ["view", "read_content", "update", "revoke", "delete", "view_access_log"] as const) {
      expect(allowed(owner, action)).toBe(true)
    }
    expect(allowed(owner, "legal_hold")).toBe(false)
  })

  it("denies an unrelated colleague every action", () => {
    for (const action of [
      "view",
      "read_content",
      "update",
      "revoke",
      "delete",
      "legal_hold",
      "view_access_log",
    ] as const) {
      expect(allowed(actor(), action)).toBe(false)
    }
  })

  it("grants a named user view but not management", () => {
    const alice = actor({ userId: ALICE })
    const grants = [grant({})]
    expect(allowed(alice, "view", grants)).toBe(true)
    expect(allowed(alice, "read_content", grants)).toBe(true)
    expect(allowed(alice, "update", grants)).toBe(false)
    expect(allowed(alice, "delete", grants)).toBe(false)
    expect(allowed(alice, "view_access_log", grants)).toBe(false)
  })

  it("evaluates role grants at read time, so a role change mid-life adds and removes access", () => {
    const grants = [grant({ subjectType: "role", subjectId: ROLE_ENG })]
    const before = actor({ roleIds: [] })
    const promoted = actor({ roleIds: [ROLE_ENG] })
    const demoted = actor({ roleIds: [] })
    expect(allowed(before, "read_content", grants)).toBe(false)
    expect(allowed(promoted, "read_content", grants)).toBe(true)
    expect(allowed(demoted, "read_content", grants)).toBe(false)
  })

  it("matches a department exactly, and its subtree only when both the grant and policy allow it", () => {
    const child = actor({ departmentId: DEPT_CHILD, departmentAncestry: [DEPT_ROOT, DEPT_CHILD] })
    const exact = [grant({ subjectType: "department", subjectId: DEPT_ROOT })]
    const subtree = [grant({ subjectType: "department", subjectId: DEPT_ROOT, includeSubDepartments: true })]
    expect(allowed(child, "view", exact)).toBe(false)
    expect(allowed(child, "view", subtree)).toBe(true)
    const noSubtree = { ...POLICY, audience: { ...POLICY.audience, includeSubDepartments: false } }
    expect(allowed(child, "view", subtree, record(), noSubtree)).toBe(false)
    expect(allowed(actor({ departmentId: DEPT_ROOT, departmentAncestry: [DEPT_ROOT] }), "view", exact)).toBe(true)
  })

  it("stops honouring an audience kind as soon as policy disables it", () => {
    const alice = actor({ userId: ALICE })
    const noUsers = { ...POLICY, audience: { ...POLICY.audience, users: false } }
    expect(allowed(alice, "view", [grant({})], record(), noUsers)).toBe(false)
  })

  it("locks a support export to the configured support roles", () => {
    const support = record({ purpose: "support" })
    const supportRole = [grant({ subjectType: "role", subjectId: ROLE_SUPPORT })]
    const otherRole = [grant({ subjectType: "role", subjectId: ROLE_ENG })]
    expect(allowed(actor({ roleIds: [ROLE_SUPPORT] }), "read_content", supportRole, support)).toBe(true)
    expect(allowed(actor({ roleIds: [ROLE_ENG] }), "read_content", otherRole, support)).toBe(false)
    expect(allowed(actor({ userId: ALICE }), "read_content", [grant({})], support)).toBe(false)
    const roleRemoved = { ...POLICY, supportRoleIds: [] }
    expect(allowed(actor({ roleIds: [ROLE_SUPPORT] }), "read_content", supportRole, support, roleRemoved)).toBe(false)
  })
})

describe("expiry and revocation on every read path", () => {
  const expired = record({ expiresAt: new Date(NOW.getTime() - 1) })
  const revoked = record({ revokedAt: new Date(NOW.getTime() - 1000) })
  const grants = [grant({})]

  for (const [label, rec] of [
    ["expired", expired],
    ["revoked", revoked],
  ] as const) {
    it(`hides a ${label} export from grantees on every read action`, () => {
      for (const action of READ_ACTIONS) expect(allowed(actor({ userId: ALICE }), action, grants, rec)).toBe(false)
    })

    it(`keeps a ${label} export's content from the owner and the admin`, () => {
      expect(allowed(actor({ userId: OWNER }), "read_content", [], rec)).toBe(false)
      expect(allowed(actor({ isAdmin: true }), "read_content", [], rec)).toBe(false)
      expect(allowed(actor({ userId: OWNER }), "view", [], rec)).toBe(true)
    })
  }

  it("lets a content-reading admin read held content after expiry, and nobody else", () => {
    const held = record({ expiresAt: new Date(NOW.getTime() - 1), legalHold: true })
    expect(allowed(actor({ isAdmin: true }), "read_content", [], held)).toBe(false)
    expect(allowed(actor({ isAdmin: true, isContentReader: true }), "read_content", [], held)).toBe(true)
    expect(allowed(actor({ userId: OWNER }), "read_content", [], held)).toBe(false)
  })

  it("does not allow updating or re-revoking a revoked export", () => {
    expect(allowed(actor({ userId: OWNER }), "update", [], revoked)).toBe(false)
    expect(allowed(actor({ userId: OWNER }), "revoke", [], revoked)).toBe(false)
  })
})

describe("admin access", () => {
  const admin = actor({ isAdmin: true, isContentReader: true })

  it("never reads content through manage_platform alone", () => {
    expect(allowed(actor({ isAdmin: true }), "read_content")).toBe(false)
  })

  it("reads content by default when it also holds view_observability_content, audited elsewhere", () => {
    expect(allowed(admin, "read_content")).toBe(true)
  })

  it("reads only support or held content under support_and_hold_only", () => {
    const restricted = { ...POLICY, adminContentAccess: "support_and_hold_only" as const }
    expect(allowed(admin, "read_content", [], record(), restricted)).toBe(false)
    expect(allowed(admin, "read_content", [], record({ purpose: "support" }), restricted)).toBe(true)
    expect(allowed(admin, "read_content", [], record({ legalHold: true }), restricted)).toBe(true)
    expect(allowed(admin, "view", [], record(), restricted)).toBe(true)
  })

  it("can always delete while an owner needs ownerCanDelete", () => {
    const noOwnerDelete = { ...POLICY, ownerCanDelete: false }
    expect(allowed(admin, "delete", [], record(), noOwnerDelete)).toBe(true)
    expect(allowed(actor({ userId: OWNER }), "delete", [], record(), noOwnerDelete)).toBe(false)
  })
})

describe("helpers", () => {
  it("returns the department ancestry from a materialised path", () => {
    expect(departmentAncestryFromPath(`/${DEPT_ROOT}/${DEPT_CHILD}`)).toEqual([DEPT_ROOT, DEPT_CHILD])
  })

  it("turns a malformed id into the same 404 as a missing export", () => {
    for (const raw of ["not-a-uuid", "", undefined, "../etc", `${OWNER}\r\n`, `${OWNER}\u0000`]) {
      expect(() => parseExportId(raw)).toThrow(expect.objectContaining({ status: 404 }))
    }
    expect(parseExportId(OWNER)).toBe(OWNER)
  })
})

describe("exportAuthority", () => {
  it("gives export governance and content reads only to console users", () => {
    expect(exportAuthority([{ permissions: { console_access: true, manage_platform: true } }])).toEqual({
      isAdmin: true,
      isContentReader: false,
    })
    expect(
      exportAuthority([
        { permissions: { console_access: true } },
        { permissions: { manage_platform: true, view_observability_content: true } },
      ]),
    ).toEqual({ isAdmin: true, isContentReader: true })
  })

  it("ignores manage_platform and content for an app account without console_access", () => {
    expect(exportAuthority([{ permissions: { manage_platform: true, view_observability_content: true } }])).toEqual({
      isAdmin: false,
      isContentReader: false,
    })
  })
})

describe("gatewayDeleteVerdict", () => {
  const ownerCannotDelete = { ...POLICY, ownerCanDelete: false }
  const verdict = (who: ExportActor, rec: ExportRecord, policy = POLICY) =>
    gatewayDeleteVerdict(who, rec, canAccessExport(who, rec, [], "delete", policy, NOW))

  it("tells the owner a held copy is held even when owners may not delete", () => {
    expect(verdict(actor({ userId: OWNER }), record({ legalHold: true }), ownerCannotDelete)).toBe("held")
  })

  it("tells the owner a held copy is held when owners may delete", () => {
    expect(verdict(actor({ userId: OWNER }), record({ legalHold: true }))).toBe("held")
  })

  it("tells an admin a held copy is held", () => {
    expect(verdict(actor({ userId: ALICE, isAdmin: true }), record({ legalHold: true }))).toBe("held")
  })

  it("does not reveal a held copy to someone with no right to it", () => {
    expect(verdict(actor(), record({ legalHold: true }))).toBe("deny")
  })

  it("denies the owner an unheld copy when owners may not delete", () => {
    expect(verdict(actor({ userId: OWNER }), record(), ownerCannotDelete)).toBe("deny")
  })

  it("deletes an unheld copy for the owner when owners may delete", () => {
    expect(verdict(actor({ userId: OWNER }), record())).toBe("delete")
  })
})
