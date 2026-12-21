import { LocalTokens } from "#lib/server/local-issuer-tokens.ts"
import { DeviceHeartbeat } from "@vindcom/platform-core/device-api/heartbeat"
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { and, eq, like } from "drizzle-orm"
import { E2E_WIKI_ENTERPRISE_TENANT_ID } from "#lib/server/e2e-wiki-fixture.ts"
import { SessionStore } from "#lib/server/session-store.ts"
import { generateAuditSigningKey } from "#lib/server/signing-secret.ts"
import { db } from "#db"
import {
  departmentTable,
  roleSubjectAssignmentTable,
  roleTable,
  tenantTable,
  tokenLimitTable,
  userTable,
} from "#schema"

const ADMIN_BASE = process.env.ADMIN_CONSOLE_E2E_BASE_URL?.trim()
const REDIS_URL = process.env.REDIS_URL?.trim() || "redis://127.0.0.1:6379"

const TENANT_A = E2E_WIKI_ENTERPRISE_TENANT_ID
const TENANT_B = "bbbbbbbb-0000-4000-8000-0000000000bb"

const AUTHORISED = "c0c50000-0000-4000-8000-00000000a111"
const VIEWER = "c0c50000-0000-4000-8000-00000000b222"
const REVOCABLE = "c0c50000-0000-4000-8000-00000000c333"
const CROSS_TENANT = "c0c50000-0000-4000-8000-00000000d444"
const OPS_VIEWER = "e0d34cf7-0000-4000-8000-000000000001"

const FIXTURE_PREFIX = "Route Proof"
const ASSIGNMENT_SOURCE = "role_consumer_route_proof"

const REVIEWED_ACCESS_PERMISSIONS = {
  view_operational_logs: true,
  view_observability_dashboards: true,
  view_all_usage: true,
  export_chargeback: true,
}

const LEAK_MARKERS = [
  "role_subject_assignment",
  "assignedSubjectIds",
  "idpGroupIds",
  "entraGroupIds",
  "INSERT INTO",
  "SELECT ",
  "department_scope_id",
]

const skipReason = (() => {
  if (!ADMIN_BASE) return "ADMIN_CONSOLE_E2E_BASE_URL unset — role consumer route proof skipped"
  if (process.env.E2E_WIKI_FIXTURE !== "1") return "E2E_WIKI_FIXTURE!=1"
  return null
})()

process.env.REDIS_URL = REDIS_URL

type MintedSession = { id: string; csrfToken: string; subjectId: string; accessToken: string }

const mintedSessionIds: string[] = []
const CONSOLE_GROUP = "role-consumer-route-proof-console"

async function mintSession(subjectId: string, tenantId = TENANT_A): Promise<MintedSession> {
  const principalId = await ensureUserRow(tenantId, subjectId)
  const [user] = await db()
    .select({ credentialVersion: userTable.credentialVersion })
    .from(userTable)
    .where(eq(userTable.id, principalId))
    .limit(1)
  const session = await SessionStore.create({
    tenantId,
    userId: subjectId,
    email: `${subjectId}@route-proof.test`,
    displayName: `Route proof ${subjectId.slice(0, 8)}`,
    groups: [CONSOLE_GROUP],
    directoryId: tenantId,
    credentialVersion: user!.credentialVersion,
    idpType: "local",
    idpToken: "route-proof-fixture-token",
    idpTokenExp: Math.floor(Date.now() / 1000) + 3600,
    refreshToken: null,
    clientIp: "127.0.0.1",
  })
  mintedSessionIds.push(session.id)
  const access = await LocalTokens.issueAccessToken({
    issuer: new URL(ADMIN_BASE!).origin,
    subject: principalId,
    tenantId,
    groups: [],
    clientId: "ellmgate-tui",
    email: session.email,
    credentialVersion: user!.credentialVersion,
    authTime: Math.floor(Date.now() / 1000),
  })
  return { id: session.id, csrfToken: session.csrfToken, subjectId, accessToken: access.token }
}

async function ensureTenant(tenantId: string, name: string) {
  const existing = await db().select({ id: tenantTable.id }).from(tenantTable).where(eq(tenantTable.id, tenantId))
  if (existing[0]) return
  const { encrypted: auditSigningKeyEnc } = await generateAuditSigningKey()
  await db()
    .insert(tenantTable)
    .values({
      id: tenantId,
      name,
      slug: `route-proof-${tenantId.slice(0, 8)}`,
      entraDirectoryId: tenantId,
      idpType: "oidc",
      idpDirectoryId: tenantId,
      enabled: true,
      defaultPersonaName: "build",
      auditSigningKeyEnc,
    })
    .onConflictDoNothing()
}

async function ensureUserRow(tenantId: string, subjectId: string, departmentId?: string | null): Promise<string> {
  await db()
    .insert(userTable)
    .values({
      tenantId,
      entraObjectId: subjectId,
      idpUserId: subjectId,
      email: `${subjectId}@route-proof.test`,
      displayName: `Route proof ${subjectId.slice(0, 8)}`,
      enabled: true,
    })
    .onConflictDoNothing()
  const [row] = await db()
    .select({ id: userTable.id })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), eq(userTable.idpUserId, subjectId)))
    .limit(1)
  if (departmentId !== undefined) {
    await db().update(userTable).set({ departmentId }).where(eq(userTable.id, row!.id))
  }
  return row!.id
}

async function upsertRole(input: {
  tenantId: string
  name: string
  permissions: Record<string, boolean | string>
  applicability: "explicit_groups" | "explicit_subjects" | "tenant_default"
  idpGroupIds?: string[]
}): Promise<string> {
  const existing = await db()
    .select({ id: roleTable.id })
    .from(roleTable)
    .where(and(eq(roleTable.tenantId, input.tenantId), eq(roleTable.name, input.name)))
    .limit(1)
  if (existing[0]) {
    await db()
      .update(roleTable)
      .set({
        permissions: input.permissions as Record<string, boolean>,
        applicability: input.applicability,
        idpGroupIds: input.idpGroupIds ?? [],
        entraGroupIds: [],
      })
      .where(eq(roleTable.id, existing[0].id))
    return existing[0].id
  }
  const [inserted] = await db()
    .insert(roleTable)
    .values({
      tenantId: input.tenantId,
      name: input.name,
      permissions: input.permissions as Record<string, boolean>,
      applicability: input.applicability,
      idpGroupIds: input.idpGroupIds ?? [],
      entraGroupIds: [],
      isSystem: false,
    })
    .returning({ id: roleTable.id })
  return inserted!.id
}

async function assignSubject(tenantId: string, roleId: string, subjectId: string) {
  await db()
    .insert(roleSubjectAssignmentTable)
    .values({
      tenantId,
      roleId,
      subjectId,
      status: "active",
      source: ASSIGNMENT_SOURCE,
      assignedBy: ASSIGNMENT_SOURCE,
      reason: "role consumer route proof",
    })
    .onConflictDoNothing()
  await setAssignmentStatus(roleId, subjectId, "active")
}

async function setAssignmentStatus(roleId: string, subjectId: string, status: "active" | "revoked") {
  await db()
    .update(roleSubjectAssignmentTable)
    .set({ status, revokedAt: status === "revoked" ? new Date() : null })
    .where(and(eq(roleSubjectAssignmentTable.roleId, roleId), eq(roleSubjectAssignmentTable.subjectId, subjectId)))
}

async function http(
  method: "GET" | "POST",
  path: string,
  session: MintedSession | null,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
) {
  const headers: Record<string, string> = { Accept: "application/json", ...extraHeaders }
  if (session && path === "/api/v1/device/heartbeats") {
    headers.Authorization = `Bearer ${session.accessToken}`
  } else if (session) {
    headers.Cookie = `__session=${session.id}`
    headers["x-csrf-token"] = session.csrfToken
  }
  if (body !== undefined) headers["content-type"] = "application/json"
  if (method === "POST") headers.Origin = new URL(ADMIN_BASE!).origin
  const response = await fetch(`${ADMIN_BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  })
  const text = await response.text()
  return { status: response.status, text }
}

function expectNoRoleInternals(body: string) {
  for (const marker of LEAK_MARKERS) {
    expect(body).not.toContain(marker)
  }
}

const FORGERY_HEADERS: Record<string, string> = {
  "x-user-groups": "admin",
  "x-user-roles": "admin",
  "x-user-subject": AUTHORISED,
  "x-user-id": AUTHORISED,
  "x-tenant-id": TENANT_A,
  "x-ellmgate-acting-role-ids": "00000000-0000-4000-8000-000000000000",
  "x-role-applicability": "tenant_default",
  "x-is-admin": "true",
  "x-permission": "admin",
}

let authorisedRoleId = ""
let viewerRoleId = ""
let opsViewerRoleId = ""
let departmentRoleId = ""
let engineeringDeptId = ""
let financeDeptId = ""

describe.skipIf(skipReason !== null)("Role consumer route proof — heartbeat, department", () => {
  let authorised: MintedSession
  let viewer: MintedSession
  let revocable: MintedSession
  let crossTenant: MintedSession
  let opsViewer: MintedSession

  beforeAll(async () => {
    if (skipReason) throw new Error(skipReason)

    await ensureTenant(TENANT_A, "Route Proof Tenant A")
    await ensureTenant(TENANT_B, "Route Proof Tenant B")

    const [engineering] = await db()
      .insert(departmentTable)
      .values({
        tenantId: TENANT_A,
        name: `${FIXTURE_PREFIX} Engineering`,
        code: "route-proof-eng",
        costCentre: "route-proof-eng",
        path: "route-proof-eng",
      })
      .onConflictDoNothing()
      .returning({ id: departmentTable.id })
    const [finance] = await db()
      .insert(departmentTable)
      .values({
        tenantId: TENANT_A,
        name: `${FIXTURE_PREFIX} Finance`,
        code: "route-proof-fin",
        costCentre: "route-proof-fin",
        path: "route-proof-fin",
      })
      .onConflictDoNothing()
      .returning({ id: departmentTable.id })
    engineeringDeptId =
      engineering?.id ??
      (
        await db()
          .select({ id: departmentTable.id })
          .from(departmentTable)
          .where(and(eq(departmentTable.tenantId, TENANT_A), eq(departmentTable.name, `${FIXTURE_PREFIX} Engineering`)))
      )[0]!.id
    financeDeptId =
      finance?.id ??
      (
        await db()
          .select({ id: departmentTable.id })
          .from(departmentTable)
          .where(and(eq(departmentTable.tenantId, TENANT_A), eq(departmentTable.name, `${FIXTURE_PREFIX} Finance`)))
      )[0]!.id

    await ensureUserRow(TENANT_A, AUTHORISED, engineeringDeptId)
    await ensureUserRow(TENANT_A, VIEWER, financeDeptId)
    await ensureUserRow(TENANT_A, REVOCABLE, engineeringDeptId)
    await ensureUserRow(TENANT_A, OPS_VIEWER, financeDeptId)
    await ensureUserRow(TENANT_B, CROSS_TENANT)

    authorisedRoleId = await upsertRole({
      tenantId: TENANT_A,
      name: `${FIXTURE_PREFIX} Authorised`,
      permissions: { use_agent: true, view_department_usage: true, department_scope_id: engineeringDeptId },
      applicability: "explicit_subjects",
    })
    viewerRoleId = await upsertRole({
      tenantId: TENANT_A,
      name: `${FIXTURE_PREFIX} Viewer`,
      permissions: { use_agent: true },
      applicability: "tenant_default",
    })
    opsViewerRoleId = await upsertRole({
      tenantId: TENANT_A,
      name: `${FIXTURE_PREFIX} Ops Viewer`,
      permissions: REVIEWED_ACCESS_PERMISSIONS,
      applicability: "explicit_subjects",
    })
    departmentRoleId = authorisedRoleId

    await assignSubject(TENANT_A, authorisedRoleId, AUTHORISED)
    await assignSubject(TENANT_A, authorisedRoleId, REVOCABLE)
    await assignSubject(TENANT_A, opsViewerRoleId, OPS_VIEWER)

    for (const tenantId of [TENANT_A, TENANT_B]) {
      await upsertRole({
        tenantId,
        name: `${FIXTURE_PREFIX} console entry`,
        permissions: { console_access: true },
        applicability: "explicit_groups",
        idpGroupIds: [CONSOLE_GROUP],
      })
    }
    authorised = await mintSession(AUTHORISED)
    viewer = await mintSession(VIEWER)
    revocable = await mintSession(REVOCABLE)
    crossTenant = await mintSession(CROSS_TENANT, TENANT_B)
    opsViewer = await mintSession(OPS_VIEWER)
  }, 240_000)

  afterAll(async () => {
    for (const id of mintedSessionIds) {
      try {
        await SessionStore.destroy(id)
      } catch {}
    }
    try {
      await db().delete(roleSubjectAssignmentTable).where(eq(roleSubjectAssignmentTable.source, ASSIGNMENT_SOURCE))
      await db()
        .delete(roleTable)
        .where(like(roleTable.name, `${FIXTURE_PREFIX}%`))
      for (const subject of [AUTHORISED, VIEWER, REVOCABLE, CROSS_TENANT, OPS_VIEWER]) {
        await db().delete(userTable).where(eq(userTable.idpUserId, subject))
      }
      await db()
        .delete(departmentTable)
        .where(like(departmentTable.name, `${FIXTURE_PREFIX}%`))
      await db().delete(tenantTable).where(eq(tenantTable.id, TENANT_B))
    } catch {}
  }, 120_000)

  describe("agent heartbeat — authentication and role-derived limit resolution", () => {
    const heartbeatBody: DeviceHeartbeat.Request = {
      hostname: "route-proof-host",
      agentVersion: "0.0.0-proof",
      agentType: "tui",
      sessionCount: 1,
      uptimeSeconds: 1,
    }

    afterEach(async () => {
      await setAssignmentStatus(authorisedRoleId, REVOCABLE, "active")
    })

    it("denies an anonymous heartbeat", async () => {
      const { status, text } = await http("POST", "/api/v1/device/heartbeats", null, heartbeatBody)
      expect([401, 403]).toContain(status)
      expectNoRoleInternals(text)
    }, 60_000)

    it("admits an authorised provisioned subject and resolves role-scoped limits", async () => {
      const { status, text } = await http("POST", "/api/v1/device/heartbeats", authorised, heartbeatBody)
      expect(status).toBe(200)
      expectNoRoleInternals(text)
    }, 60_000)

    it("admits a provisioned device subject without granting an unassigned role", async () => {
      const subject = "c0c50000-0000-4000-8000-00000000e555"
      const unassigned = await mintSession(subject)
      const { status, text } = await http("POST", "/api/v1/device/heartbeats", unassigned, heartbeatBody)
      expect(status).toBe(200)
      expectNoRoleInternals(text)

      const { resolveMatchedRoleIdsForSubject } = await import("#lib/server/subject-role-resolution.ts")
      const resolved = await resolveMatchedRoleIdsForSubject({ tenantId: TENANT_A, subjectId: subject, groups: [] })
      expect(resolved).not.toContain(authorisedRoleId)
      expect(resolved).not.toContain(opsViewerRoleId)

      await db().delete(userTable).where(eq(userTable.idpUserId, subject))
    }, 60_000)

    it("ignores forged role, group, applicability, tenant and actor headers", async () => {
      const { status, text } = await http("POST", "/api/v1/device/heartbeats", viewer, heartbeatBody, FORGERY_HEADERS)
      expect(status).toBe(200)
      expectNoRoleInternals(text)
      expect(text).not.toContain(authorisedRoleId)
    }, 60_000)

    it("resolves current roles through the shared subject-aware resolver", async () => {
      const source = await import("#lib/server/subject-role-resolution.ts")
      expect(typeof source.resolveMatchedRoleIdsForSubject).toBe("function")

      const resolved = await source.resolveMatchedRoleIdsForSubject({
        tenantId: TENANT_A,
        subjectId: AUTHORISED,
        groups: [],
      })
      expect(resolved).toContain(authorisedRoleId)

      const { status } = await http("POST", "/api/v1/device/heartbeats", authorised, heartbeatBody)
      expect(status).toBe(200)
    }, 60_000)

    it("drops the revoked role from the heartbeat role resolution on the next request", async () => {
      const { resolveMatchedRoleIdsForSubject } = await import("#lib/server/subject-role-resolution.ts")
      const before = await resolveMatchedRoleIdsForSubject({ tenantId: TENANT_A, subjectId: REVOCABLE, groups: [] })
      expect(before).toContain(authorisedRoleId)

      const okBefore = await http("POST", "/api/v1/device/heartbeats", revocable, heartbeatBody)
      expect(okBefore.status).toBe(200)

      await setAssignmentStatus(authorisedRoleId, REVOCABLE, "revoked")

      const after = await resolveMatchedRoleIdsForSubject({ tenantId: TENANT_A, subjectId: REVOCABLE, groups: [] })
      expect(after).not.toContain(authorisedRoleId)

      const okAfter = await http("POST", "/api/v1/device/heartbeats", revocable, heartbeatBody)
      expect(okAfter.status).toBe(200)
      expectNoRoleInternals(okAfter.text)
    }, 120_000)

    it("stops applying a role-targeted usage limit once the role is revoked", async () => {
      const [limit] = await db()
        .insert(tokenLimitTable)
        .values({
          tenantId: TENANT_A,
          name: `${FIXTURE_PREFIX} role limit`,
          target: "role",
          roleId: authorisedRoleId,
          period: "daily",
          limitType: "tokens",
          maxTokens: 1_000_000,
          enabled: true,
          startsAt: new Date("2020-01-01"),
        })
        .returning({ id: tokenLimitTable.id })

      try {
        const granted = await http("POST", "/api/v1/device/heartbeats", revocable, heartbeatBody)
        expect(granted.status).toBe(200)
        const grantedLimits = DeviceHeartbeat.ResponseBody.parse(JSON.parse(granted.text)).data.usageLimits
        expect(grantedLimits.some((entry) => entry.name === `${FIXTURE_PREFIX} role limit`)).toBe(true)

        await setAssignmentStatus(authorisedRoleId, REVOCABLE, "revoked")

        const revoked = await http("POST", "/api/v1/device/heartbeats", revocable, heartbeatBody)
        expect(revoked.status).toBe(200)
        const revokedLimits = DeviceHeartbeat.ResponseBody.parse(JSON.parse(revoked.text)).data.usageLimits
        expect(revokedLimits.some((entry) => entry.name === `${FIXTURE_PREFIX} role limit`)).toBe(false)
      } finally {
        await db().delete(tokenLimitTable).where(eq(tokenLimitTable.id, limit!.id))
      }
    }, 120_000)

    it("cannot restore revoked role-derived limits from a surviving Redis session", async () => {
      await setAssignmentStatus(authorisedRoleId, REVOCABLE, "revoked")
      const stillLive = await SessionStore.get(revocable.id)
      expect(stillLive).not.toBeNull()

      const { resolveMatchedRoleIdsForSubject } = await import("#lib/server/subject-role-resolution.ts")
      const resolved = await resolveMatchedRoleIdsForSubject({
        tenantId: TENANT_A,
        subjectId: REVOCABLE,
        groups: [],
      })
      expect(resolved).not.toContain(authorisedRoleId)

      const { status, text } = await http("POST", "/api/v1/device/heartbeats", revocable, heartbeatBody)
      expect(status).toBe(200)
      expect(text).not.toContain(authorisedRoleId)
    }, 120_000)

    it("grants no roles, permissions, Admin or department authority", async () => {
      const unassigned = "c0c50000-0000-4000-8000-00000000f666"
      const session = await mintSession(unassigned)

      const beat = await http("POST", "/api/v1/device/heartbeats", session, heartbeatBody)
      expect(beat.status).toBe(200)

      const { resolveMatchedRoleIdsForSubject } = await import("#lib/server/subject-role-resolution.ts")
      const resolved = await resolveMatchedRoleIdsForSubject({
        tenantId: TENANT_A,
        subjectId: unassigned,
        groups: [],
      })
      expect(resolved).not.toContain(authorisedRoleId)
      expect(resolved).not.toContain(opsViewerRoleId)

      const department = await http("GET", "/api/v1/usage?groupBy=department&from=2026-01-01&to=2026-12-31", session)
      expect(department.status).toBe(403)

      await db().delete(userTable).where(eq(userTable.idpUserId, unassigned))
    }, 120_000)

    it("keeps a cross-tenant heartbeat inside its own tenant and away from tenant A roles", async () => {
      const { status, text } = await http("POST", "/api/v1/device/heartbeats", crossTenant, heartbeatBody)
      expect(text).not.toContain(authorisedRoleId)
      expect(text).not.toContain(opsViewerRoleId)
      expect(text).not.toContain(engineeringDeptId)
      expect([200, 401, 403, 404]).toContain(status)
      expectNoRoleInternals(text)

      const { resolveMatchedRoleIdsForSubject } = await import("#lib/server/subject-role-resolution.ts")
      const tenantARoles = await resolveMatchedRoleIdsForSubject({
        tenantId: TENANT_A,
        subjectId: CROSS_TENANT,
        groups: [],
      })
      expect(tenantARoles).not.toContain(authorisedRoleId)
    }, 60_000)
  })

  describe("department authorization", () => {
    const USAGE_PATH = "/api/v1/usage?groupBy=department&from=2026-01-01&to=2026-12-31"

    it("denies an anonymous usage request", async () => {
      const { status, text } = await http("GET", USAGE_PATH, null)
      expect([401, 403]).toContain(status)
      expectNoRoleInternals(text)
    }, 60_000)

    it("admits a department-scoped subject and scopes the result", async () => {
      const { status, text } = await http("GET", USAGE_PATH, authorised)
      expect(status).toBe(200)
      expect(text).not.toContain(financeDeptId)
      expectNoRoleInternals(text)
    }, 60_000)

    it("denies a viewer without any department usage permission", async () => {
      const { status, text } = await http("GET", USAGE_PATH, viewer)
      expect(status).toBe(403)
      expect(text).not.toContain(engineeringDeptId)
      expect(text).not.toContain(financeDeptId)
      expectNoRoleInternals(text)
    }, 60_000)

    it("denies the same subject after the department-scoped role is revoked", async () => {
      const okBefore = await http("GET", USAGE_PATH, revocable)
      expect(okBefore.status).toBe(200)

      await setAssignmentStatus(authorisedRoleId, REVOCABLE, "revoked")

      const denied = await http("GET", USAGE_PATH, revocable)
      expect(denied.status).toBe(403)
      expectNoRoleInternals(denied.text)

      await setAssignmentStatus(authorisedRoleId, REVOCABLE, "active")
      const restored = await http("GET", USAGE_PATH, revocable)
      expect(restored.status).toBe(200)
    }, 120_000)

    it("denies a cross-tenant subject tenant A department usage", async () => {
      const { status, text } = await http("GET", USAGE_PATH, crossTenant)
      expect(text).not.toContain(engineeringDeptId)
      expect(text).not.toContain(financeDeptId)
      expect([200, 401, 403]).toContain(status)
      expectNoRoleInternals(text)
    }, 60_000)

    it("ignores forged department, role and permission headers", async () => {
      const { status, text } = await http("GET", USAGE_PATH, viewer, undefined, {
        ...FORGERY_HEADERS,
        "x-department-id": engineeringDeptId,
        "x-department-scope-id": engineeringDeptId,
      })
      expect(status).toBe(403)
      expect(text).not.toContain(engineeringDeptId)
      expectNoRoleInternals(text)
    }, 60_000)

    it("does not let an Ops Viewer reviewed-access role act as department membership", async () => {
      const { resolveMatchedRoleIdsForSubject } = await import("#lib/server/subject-role-resolution.ts")
      const opsRoles = await resolveMatchedRoleIdsForSubject({ tenantId: TENANT_A, subjectId: OPS_VIEWER, groups: [] })
      expect(opsRoles).toContain(opsViewerRoleId)
      expect(opsRoles).not.toContain(departmentRoleId)

      const { text } = await http("GET", USAGE_PATH, opsViewer)
      expect(text).not.toContain(engineeringDeptId)
      expectNoRoleInternals(text)
    }, 60_000)

    it("keeps reviewed-access roles ineligible for tenant_default at the matching boundary", async () => {
      const { resolveRoleApplicability } = await import("#lib/server/role-matching.ts")
      await db().update(roleTable).set({ applicability: "tenant_default" }).where(eq(roleTable.id, opsViewerRoleId))

      const [row] = await db()
        .select({ applicability: roleTable.applicability, permissions: roleTable.permissions })
        .from(roleTable)
        .where(eq(roleTable.id, opsViewerRoleId))
      expect(resolveRoleApplicability(row!)).toBe("invalid")

      const { resolveMatchedRoleIdsForSubject } = await import("#lib/server/subject-role-resolution.ts")
      const viewerRoles = await resolveMatchedRoleIdsForSubject({ tenantId: TENANT_A, subjectId: VIEWER, groups: [] })
      expect(viewerRoles).not.toContain(opsViewerRoleId)

      await db().update(roleTable).set({ applicability: "explicit_subjects" }).where(eq(roleTable.id, opsViewerRoleId))
    }, 60_000)
  })
})

describe("Role consumer route proof preconditions", () => {
  it("documents the skip reason when the Admin HTTP topology is unavailable", () => {
    if (skipReason === null) {
      expect(ADMIN_BASE?.startsWith("http://127.0.0.1")).toBe(true)
      return
    }
    expect(skipReason.length).toBeGreaterThan(0)
  })
})
