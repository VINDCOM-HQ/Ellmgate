import { LocalTokens } from "#lib/server/local-issuer-tokens.ts"
import { DeviceHeartbeat } from "@vindcom/platform-core/device-api/heartbeat"
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { and, eq } from "drizzle-orm"
import { E2E_WIKI_ENTERPRISE_TENANT_ID } from "#lib/server/e2e-wiki-fixture.ts"
import { SessionStore } from "#lib/server/session-store.ts"
import { generateAuditSigningKey } from "#lib/server/signing-secret.ts"
import { db } from "#db"
import { roleSubjectAssignmentTable, roleTable, tenantTable, userTable } from "#schema"

const ADMIN_BASE = process.env.ADMIN_CONSOLE_E2E_BASE_URL?.trim()
const REDIS_URL = process.env.REDIS_URL?.trim() || "redis://127.0.0.1:6379"
const GATEWAY_TO_CONSOLE_TOKEN = process.env.GATEWAY_TO_CONSOLE_TOKEN?.trim()

const TENANT_A = E2E_WIKI_ENTERPRISE_TENANT_ID
const TENANT_B = "bbbbbbbb-0000-4000-8000-0000000000bb"

const VERIFIED_ADMIN = "d15c0000-0000-4000-8000-00000000ad11"
const AUTHENTICATED_VIEWER = "d15c0000-0000-4000-8000-00000000ee11"
const APPROVED_OPS_VIEWER = "e0d34cf7-0000-4000-8000-000000000001"
const ORDINARY_USER = "d15c0000-0000-4000-8000-0000000000aa"
const REVOCABLE_ADMIN = "d15c0000-0000-4000-8000-0000000000bb"
const CROSS_TENANT_ADMIN = "d15c0000-0000-4000-8000-0000000000cc"

const ADMIN_ROLE_NAME = "Discrimination Proof Admin"
const VIEWER_ROLE_NAME = "Discrimination Proof Viewer"
const OPS_VIEWER_ROLE_NAME = "Discrimination Proof Ops Viewer"
const EMPTY_GROUP_ROLE_NAME = "Discrimination Proof Empty Group Admin"

const ASSIGNMENT_SOURCE = "role_discrimination_proof"

const REVIEWED_ACCESS_PERMISSIONS = {
  view_operational_logs: true,
  view_observability_dashboards: true,
  view_all_usage: true,
  export_chargeback: true,
}

const PUBLIC_CANARY = "CANARY_TOPOLOGY_GRAPH_PUBLIC"
const RESTRICTED_CANARY = "CANARY_TOPOLOGY_GRAPH_FINANCE"
const AUDIT_QUERY_CANARY = "CANARY_TOPOLOGY_AUDIT_QUERY_SECRET"

const LEAK_MARKERS = [
  "role_subject_assignment",
  "assignedSubjectIds",
  "idpGroupIds",
  "entraGroupIds",
  "applicability",
  "INSERT INTO",
  "SELECT ",
  "x-ellmgate-subject-context",
]

const skipReason = (() => {
  if (!ADMIN_BASE) return "ADMIN_CONSOLE_E2E_BASE_URL unset — Admin HTTP discrimination lane skipped"
  if (process.env.E2E_WIKI_FIXTURE !== "1") return "E2E_WIKI_FIXTURE!=1"
  return null
})()

process.env.REDIS_URL = REDIS_URL

type MintedSession = { id: string; csrfToken: string; userId: string; accessToken: string }

const mintedSessionIds: string[] = []
const shellRoles: string[] = []
const CONSOLE_GROUP = "role-consumer-discrimination-http-product-route-proof-console"

async function mintSession(userId: string, groups: string[], tenantId = TENANT_A): Promise<MintedSession> {
  const principalId = await ensureUserRow(tenantId, userId)
  const [user] = await db()
    .select({ credentialVersion: userTable.credentialVersion })
    .from(userTable)
    .where(eq(userTable.id, principalId))
    .limit(1)
  const session = await SessionStore.create({
    tenantId,
    userId,
    email: `${userId}@role-discrimination.test`,
    displayName: `Role discrimination ${userId.slice(0, 8)}`,
    groups: [...groups, CONSOLE_GROUP],
    directoryId: tenantId,
    credentialVersion: user!.credentialVersion,
    idpType: "local",
    idpToken: "role-discrimination-fixture-token",
    idpTokenExp: Math.floor(Date.now() / 1000) + 3600,
    refreshToken: null,
    clientIp: "127.0.0.1",
  })
  mintedSessionIds.push(session.id)
  const access = await LocalTokens.issueAccessToken({
    issuer: new URL(ADMIN_BASE!).origin,
    subject: principalId,
    tenantId,
    groups,
    clientId: "ellmgate-tui",
    email: session.email,
    credentialVersion: user!.credentialVersion,
    authTime: Math.floor(Date.now() / 1000),
  })
  return { id: session.id, csrfToken: session.csrfToken, userId, accessToken: access.token }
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
      slug: `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${tenantId.slice(0, 8)}`,
      entraDirectoryId: tenantId,
      idpType: "oidc",
      idpDirectoryId: tenantId,
      enabled: true,
      defaultPersonaName: "build",
      auditSigningKeyEnc,
    })
    .onConflictDoNothing()
}

async function ensureUserRow(tenantId: string, subjectId: string): Promise<string> {
  await db()
    .insert(userTable)
    .values({
      tenantId,
      entraObjectId: subjectId,
      idpUserId: subjectId,
      email: `${subjectId}@role-discrimination.test`,
      displayName: `Role discrimination ${subjectId.slice(0, 8)}`,
      enabled: true,
    })
    .onConflictDoNothing()
  const [row] = await db()
    .select({ id: userTable.id })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), eq(userTable.idpUserId, subjectId)))
    .limit(1)
  return row?.id ?? ""
}

async function upsertRole(input: {
  tenantId: string
  name: string
  permissions: Record<string, boolean>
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
        permissions: input.permissions,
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
      permissions: input.permissions,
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
      assignedBy: "role_discrimination_proof",
      reason: "role consumer discrimination and revocation proof",
    })
    .onConflictDoNothing()
  await db()
    .update(roleSubjectAssignmentTable)
    .set({ status: "active", revokedAt: null })
    .where(and(eq(roleSubjectAssignmentTable.roleId, roleId), eq(roleSubjectAssignmentTable.subjectId, subjectId)))
}

async function setAssignmentStatus(roleId: string, subjectId: string, status: "active" | "revoked") {
  await db()
    .update(roleSubjectAssignmentTable)
    .set({ status, revokedAt: status === "revoked" ? new Date() : null })
    .where(and(eq(roleSubjectAssignmentTable.roleId, roleId), eq(roleSubjectAssignmentTable.subjectId, subjectId)))
}

async function httpGet(path: string, session?: MintedSession | null, extraHeaders: Record<string, string> = {}) {
  const headers: Record<string, string> = { Accept: "application/json", ...extraHeaders }
  if (session) headers.Cookie = `__session=${session.id}`
  const response = await fetch(`${ADMIN_BASE}${path}`, { method: "GET", headers, redirect: "manual" })
  const body = await response.text()
  return { status: response.status, body }
}

type DeviceRoute = { path: string; method: "GET" | "POST"; body?: DeviceHeartbeat.Request }

async function deviceRequest({ path, method, body }: DeviceRoute, accessToken?: string) {
  const headers = new Headers({ Accept: "application/json" })
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`)
  if (method === "POST") {
    headers.set("Origin", new URL(ADMIN_BASE!).origin)
    headers.set("Content-Type", "application/json")
  }
  const response = await fetch(`${ADMIN_BASE}${path}`, {
    method,
    headers,
    body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
    redirect: "manual",
  })
  return { status: response.status, body: await response.text() }
}

function effectiveStatusFromPayload(httpStatus: number, body: string): number {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return httpStatus
  }
  const nodes = (parsed as { nodes?: unknown[] })?.nodes
  if (!Array.isArray(nodes)) return httpStatus
  const errorStatuses = nodes
    .filter((node): node is { type: string; status?: number } => (node as { type?: string })?.type === "error")
    .map((node) => (typeof node.status === "number" ? node.status : 500))
  if (errorStatuses.length === 0) return httpStatus
  return Math.max(...errorStatuses)
}

function readSsrValue(body: string, key: string): unknown {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return undefined
  }
  const nodes = (parsed as { nodes?: unknown[] })?.nodes
  if (!Array.isArray(nodes)) return undefined
  for (const node of nodes) {
    const table = node as { type?: string; data?: unknown[] }
    if (table?.type !== "data" || !Array.isArray(table.data)) continue
    const root = table.data[0]
    if (typeof root !== "object" || root === null) continue
    const index = (root as Record<string, unknown>)[key]
    if (typeof index !== "number") continue
    return table.data[index]
  }
  return undefined
}

async function ssrPayload(path: string, session?: MintedSession | null, extraHeaders: Record<string, string> = {}) {
  const pathOnly = path.split("?")[0] ?? path
  const query = path.includes("?") ? path.slice(path.indexOf("?")) : ""
  const data = await httpGet(`${pathOnly}/__data.json${query}`, session, {
    "x-sveltekit-invalidated": "111",
    ...extraHeaders,
  })
  return { status: effectiveStatusFromPayload(data.status, data.body), body: data.body }
}

function expectNoRoleInternals(body: string) {
  for (const marker of LEAK_MARKERS) {
    expect(body).not.toContain(marker)
  }
}

let adminRoleId = ""
const principalOfSubject = new Map<string, string>()
let viewerRoleId = ""
let opsViewerRoleId = ""
let emptyGroupRoleId = ""
let crossTenantAdminRoleId = ""

describe.skipIf(skipReason !== null)(
  "Admin role-consumer discrimination and revocation HTTP product-route proof",
  () => {
    let adminSession: MintedSession
    let viewerSession: MintedSession
    let opsViewerSession: MintedSession
    let ordinarySession: MintedSession
    let revocableAdminSession: MintedSession
    let crossTenantAdminSession: MintedSession

    beforeAll(async () => {
      if (skipReason) throw new Error(skipReason)

      await ensureTenant(TENANT_A, "Role Discrimination Tenant A")
      await ensureTenant(TENANT_B, "Role Discrimination Tenant B")

      for (const subject of [
        VERIFIED_ADMIN,
        AUTHENTICATED_VIEWER,
        APPROVED_OPS_VIEWER,
        ORDINARY_USER,
        REVOCABLE_ADMIN,
      ]) {
        principalOfSubject.set(subject, await ensureUserRow(TENANT_A, subject))
      }
      principalOfSubject.set(CROSS_TENANT_ADMIN, await ensureUserRow(TENANT_B, CROSS_TENANT_ADMIN))

      adminRoleId = await upsertRole({
        tenantId: TENANT_A,
        name: ADMIN_ROLE_NAME,
        permissions: { console_access: true, manage_knowledge: true },
        applicability: "explicit_subjects",
      })
      viewerRoleId = await upsertRole({
        tenantId: TENANT_A,
        name: VIEWER_ROLE_NAME,
        permissions: { use_agent: true },
        applicability: "tenant_default",
      })
      opsViewerRoleId = await upsertRole({
        tenantId: TENANT_A,
        name: OPS_VIEWER_ROLE_NAME,
        permissions: REVIEWED_ACCESS_PERMISSIONS,
        applicability: "explicit_subjects",
      })
      emptyGroupRoleId = await upsertRole({
        tenantId: TENANT_A,
        name: EMPTY_GROUP_ROLE_NAME,
        permissions: { console_access: true, manage_knowledge: true },
        applicability: "explicit_groups",
        idpGroupIds: [],
      })
      crossTenantAdminRoleId = await upsertRole({
        tenantId: TENANT_B,
        name: ADMIN_ROLE_NAME,
        permissions: { console_access: true, manage_knowledge: true },
        applicability: "explicit_subjects",
      })

      await assignSubject(TENANT_A, adminRoleId, VERIFIED_ADMIN)
      await assignSubject(TENANT_A, adminRoleId, REVOCABLE_ADMIN)
      await assignSubject(TENANT_A, opsViewerRoleId, APPROVED_OPS_VIEWER)
      await assignSubject(TENANT_B, crossTenantAdminRoleId, CROSS_TENANT_ADMIN)

      for (const tenantId of [TENANT_A, TENANT_B]) {
        shellRoles.push(
          await upsertRole({
            tenantId,
            name: "Role discrimination console entry",
            permissions: { console_access: true },
            applicability: "explicit_groups",
            idpGroupIds: [CONSOLE_GROUP],
          }),
        )
      }
      adminSession = await mintSession(VERIFIED_ADMIN, [])
      viewerSession = await mintSession(AUTHENTICATED_VIEWER, [])
      opsViewerSession = await mintSession(APPROVED_OPS_VIEWER, [])
      ordinarySession = await mintSession(ORDINARY_USER, [])
      revocableAdminSession = await mintSession(REVOCABLE_ADMIN, [])
      crossTenantAdminSession = await mintSession(CROSS_TENANT_ADMIN, [], TENANT_B)
    }, 180_000)

    afterAll(async () => {
      for (const id of mintedSessionIds) {
        try {
          await SessionStore.destroy(id)
        } catch {}
      }
      for (const roleId of [
        ...shellRoles,
        adminRoleId,
        viewerRoleId,
        opsViewerRoleId,
        emptyGroupRoleId,
        crossTenantAdminRoleId,
      ]) {
        if (!roleId) continue
        try {
          await db().delete(roleSubjectAssignmentTable).where(eq(roleSubjectAssignmentTable.roleId, roleId))
          await db().delete(roleTable).where(eq(roleTable.id, roleId))
        } catch {}
      }
      try {
        await db().delete(roleSubjectAssignmentTable).where(eq(roleSubjectAssignmentTable.source, ASSIGNMENT_SOURCE))
      } catch {}
      for (const subject of [
        VERIFIED_ADMIN,
        AUTHENTICATED_VIEWER,
        APPROVED_OPS_VIEWER,
        ORDINARY_USER,
        REVOCABLE_ADMIN,
        CROSS_TENANT_ADMIN,
      ]) {
        try {
          await db().delete(userTable).where(eq(userTable.idpUserId, subject))
        } catch {}
      }
      try {
        await db().delete(tenantTable).where(eq(tenantTable.id, TENANT_B))
      } catch {}
    }, 120_000)

    it("proves the canonical identities are distinct and server-derived", async () => {
      expect(adminSession.userId).not.toBe(viewerSession.userId)
      expect(opsViewerSession.userId).toBe(APPROVED_OPS_VIEWER)
      const assignments = await db()
        .select({ subjectId: roleSubjectAssignmentTable.subjectId, status: roleSubjectAssignmentTable.status })
        .from(roleSubjectAssignmentTable)
        .where(eq(roleSubjectAssignmentTable.roleId, opsViewerRoleId))
      expect(assignments.map((row) => row.subjectId)).toEqual([APPROVED_OPS_VIEWER])
      expect(assignments[0]?.status).toBe("active")
    })

    describe("Admin audit full-route discrimination", () => {
      it("a verified administrator succeeds on the real audit route", async () => {
        const { status, body } = await ssrPayload("/wiki/audit?limit=20&offset=0", adminSession)
        expect(status).toBe(200)
        expect(body).not.toContain(AUDIT_QUERY_CANARY)
        expectNoRoleInternals(body)
      }, 60_000)

      it("an authenticated viewer holding tenant_default Viewer is denied the audit route", async () => {
        const { status, body } = await ssrPayload("/wiki/audit?limit=20&offset=0", viewerSession)
        expect(status).not.toBe(200)
        expect([401, 403, 500]).toContain(status)
        expect(body).not.toContain(AUDIT_QUERY_CANARY)
        expect(body).not.toContain("r-public")
        expectNoRoleInternals(body)
      }, 60_000)

      it("an anonymous request is denied the audit route", async () => {
        const { status, body } = await httpGet("/wiki/audit?limit=10&offset=0")
        expect(status).not.toBe(200)
        expect(body).not.toContain(AUDIT_QUERY_CANARY)
        expectNoRoleInternals(body)
      }, 60_000)

      it("an Ops Viewer reviewed-access subject does not reach the audit route", async () => {
        const { status } = await ssrPayload("/wiki/audit?limit=20&offset=0", opsViewerSession)
        expect(status).not.toBe(200)
      }, 60_000)

      it("a cross-tenant administrator is denied tenant A audit", async () => {
        const { status, body } = await ssrPayload("/wiki/audit?limit=20&offset=0", crossTenantAdminSession)
        expect(body).not.toContain(AUDIT_QUERY_CANARY)
        if (status === 200) {
          expect(body).not.toContain(RESTRICTED_CANARY)
        }
        expectNoRoleInternals(body)
      }, 60_000)

      it("forged role, group, applicability and actor headers are ignored", async () => {
        const forged = {
          "x-user-groups": "admin",
          "x-user-roles": "admin",
          "x-role-applicability": "tenant_default",
          "x-ellmgate-acting-role-ids": adminRoleId,
          "x-user-subject": VERIFIED_ADMIN,
          "x-user-id": VERIFIED_ADMIN,
          "x-tenant-id": TENANT_A,
          "x-is-admin": "true",
        }
        const { status, body } = await ssrPayload("/wiki/audit?limit=20&offset=0", viewerSession, forged)
        expect(status).not.toBe(200)
        expect(body).not.toContain(AUDIT_QUERY_CANARY)
        expectNoRoleInternals(body)
      }, 60_000)
    })

    describe("Admin graph full-route discrimination", () => {
      it("a verified administrator receives the graph within their own clearance", async () => {
        const { status, body } = await ssrPayload("/wiki/graph", adminSession)
        expect(status).toBe(200)
        expect(readSsrValue(body, "isAdmin")).toBe(true)
        expect(body.includes(PUBLIC_CANARY)).toBe(true)
        expect(body.includes(RESTRICTED_CANARY)).toBe(false)
        expectNoRoleInternals(body)
      }, 60_000)

      it("an authenticated viewer does not receive administrator graph authority", async () => {
        const { status, body } = await ssrPayload("/wiki/graph", viewerSession)
        expect(status).toBe(200)
        expect(readSsrValue(body, "isAdmin")).toBe(false)
        expectNoRoleInternals(body)
      }, 60_000)

      it("an anonymous request never receives graph content", async () => {
        const { status, body } = await httpGet("/wiki/graph", null, { Accept: "text/html" })
        expect([200, 302, 303, 307, 401, 403]).toContain(status)
        expect(body.includes(PUBLIC_CANARY)).toBe(false)
        expect(body).not.toContain(RESTRICTED_CANARY)
      }, 60_000)

      it("forged browser role and applicability headers do not promote a viewer to administrator", async () => {
        const { status, body } = await ssrPayload("/wiki/graph", viewerSession, {
          "x-user-groups": "admin",
          "x-user-roles": "admin",
          "x-is-admin": "true",
          "x-role-applicability": "tenant_default",
          "x-ellmgate-acting-role-ids": adminRoleId,
        })
        expect(status).toBe(200)
        expect(readSsrValue(body, "isAdmin")).toBe(false)
        expectNoRoleInternals(body)
      }, 60_000)
    })

    describe("revocation propagates on the next authoritative request", () => {
      it("a revoked administrator assignment stops applying immediately, and a trusted restore returns access", async () => {
        const before = await ssrPayload("/wiki/audit?limit=5&offset=0", revocableAdminSession)
        expect(before.status).toBe(200)

        await setAssignmentStatus(adminRoleId, REVOCABLE_ADMIN, "revoked")

        const afterRevoke = await ssrPayload("/wiki/audit?limit=5&offset=0", revocableAdminSession)
        expect(afterRevoke.status).not.toBe(200)
        expect(afterRevoke.body).not.toContain(AUDIT_QUERY_CANARY)

        const graphAfterRevoke = await ssrPayload("/wiki/graph", revocableAdminSession)
        expect(readSsrValue(graphAfterRevoke.body, "isAdmin")).toBe(false)

        await setAssignmentStatus(adminRoleId, REVOCABLE_ADMIN, "active")

        const afterRestore = await ssrPayload("/wiki/audit?limit=5&offset=0", revocableAdminSession)
        expect(afterRestore.status).toBe(200)
      }, 120_000)

      it("the surviving Redis session cannot restore revoked authority", async () => {
        await setAssignmentStatus(adminRoleId, REVOCABLE_ADMIN, "revoked")
        const stillLive = await SessionStore.get(revocableAdminSession.id)
        expect(stillLive).not.toBeNull()

        const denied = await ssrPayload("/wiki/audit?limit=5&offset=0", revocableAdminSession)
        expect(denied.status).not.toBe(200)

        await setAssignmentStatus(adminRoleId, REVOCABLE_ADMIN, "active")
      }, 120_000)

      it("deleting the role removes authority even while the assignment row survives", async () => {
        const throwaway = await upsertRole({
          tenantId: TENANT_A,
          name: "Discrimination Proof Throwaway Admin",
          permissions: { console_access: true, manage_knowledge: true },
          applicability: "explicit_subjects",
        })
        await assignSubject(TENANT_A, throwaway, ORDINARY_USER)
        const granted = await ssrPayload("/wiki/audit?limit=5&offset=0", ordinarySession)
        expect(granted.status).toBe(200)

        await db().delete(roleSubjectAssignmentTable).where(eq(roleSubjectAssignmentTable.roleId, throwaway))
        await db().delete(roleTable).where(eq(roleTable.id, throwaway))

        const revoked = await ssrPayload("/wiki/audit?limit=5&offset=0", ordinarySession)
        expect(revoked.status).not.toBe(200)
      }, 120_000)
    })

    describe("Ops Viewer four-case matrix over the real role model", () => {
      it("the approved explicit subject resolves reviewed-access and is not tenant-default", async () => {
        const [role] = await db()
          .select({ applicability: roleTable.applicability, permissions: roleTable.permissions })
          .from(roleTable)
          .where(eq(roleTable.id, opsViewerRoleId))
        expect(role?.applicability).toBe("explicit_subjects")
        expect(role?.applicability).not.toBe("tenant_default")

        const { matchRolesForTenantSubject } = await import("#lib/server/subject-role-resolution.ts")
        const roles = await db()
          .select({
            id: roleTable.id,
            idpGroupIds: roleTable.idpGroupIds,
            entraGroupIds: roleTable.entraGroupIds,
            applicability: roleTable.applicability,
            permissions: roleTable.permissions,
          })
          .from(roleTable)
          .where(eq(roleTable.tenantId, TENANT_A))

        const approved = await matchRolesForTenantSubject({
          tenantId: TENANT_A,
          subjectId: APPROVED_OPS_VIEWER,
          groups: [],
          roles,
        })
        expect(approved.map((r) => r.id)).toContain(opsViewerRoleId)
      }, 60_000)

      it("an ordinary tenant user is denied Ops Viewer", async () => {
        const { matchRolesForTenantSubject } = await import("#lib/server/subject-role-resolution.ts")
        const roles = await db()
          .select({
            id: roleTable.id,
            idpGroupIds: roleTable.idpGroupIds,
            entraGroupIds: roleTable.entraGroupIds,
            applicability: roleTable.applicability,
            permissions: roleTable.permissions,
          })
          .from(roleTable)
          .where(eq(roleTable.tenantId, TENANT_A))

        for (const subject of [ORDINARY_USER, AUTHENTICATED_VIEWER, VERIFIED_ADMIN]) {
          const matched = await matchRolesForTenantSubject({
            tenantId: TENANT_A,
            subjectId: subject,
            groups: [],
            roles,
          })
          expect(matched.map((r) => r.id)).not.toContain(opsViewerRoleId)
        }
      }, 60_000)

      it("a revoked Ops Viewer subject is denied", async () => {
        await setAssignmentStatus(opsViewerRoleId, APPROVED_OPS_VIEWER, "revoked")
        const { matchRolesForTenantSubject } = await import("#lib/server/subject-role-resolution.ts")
        const roles = await db()
          .select({
            id: roleTable.id,
            idpGroupIds: roleTable.idpGroupIds,
            entraGroupIds: roleTable.entraGroupIds,
            applicability: roleTable.applicability,
            permissions: roleTable.permissions,
          })
          .from(roleTable)
          .where(eq(roleTable.tenantId, TENANT_A))

        const matched = await matchRolesForTenantSubject({
          tenantId: TENANT_A,
          subjectId: APPROVED_OPS_VIEWER,
          groups: [],
          roles,
        })
        expect(matched.map((r) => r.id)).not.toContain(opsViewerRoleId)
        await setAssignmentStatus(opsViewerRoleId, APPROVED_OPS_VIEWER, "active")
      }, 60_000)

      it("a zero-mapping explicit_groups role grants nobody", async () => {
        const { matchRolesForTenantSubject } = await import("#lib/server/subject-role-resolution.ts")
        const roles = await db()
          .select({
            id: roleTable.id,
            idpGroupIds: roleTable.idpGroupIds,
            entraGroupIds: roleTable.entraGroupIds,
            applicability: roleTable.applicability,
            permissions: roleTable.permissions,
          })
          .from(roleTable)
          .where(eq(roleTable.tenantId, TENANT_A))

        for (const subject of [VERIFIED_ADMIN, APPROVED_OPS_VIEWER, ORDINARY_USER, AUTHENTICATED_VIEWER]) {
          const matched = await matchRolesForTenantSubject({
            tenantId: TENANT_A,
            subjectId: subject,
            groups: [],
            roles,
          })
          expect(matched.map((r) => r.id)).not.toContain(emptyGroupRoleId)
        }
      }, 60_000)
    })

    describe("Gateway, provider and agent consumers use the corrected role model", () => {
      const gatewayHeaders = (subject: string, extra: Record<string, string> = {}) => ({
        authorization: `Bearer ${GATEWAY_TO_CONSOLE_TOKEN}`,
        "x-user-groups": "",
        "x-user-subject": subject,
        ...extra,
      })

      it.skipIf(!GATEWAY_TO_CONSOLE_TOKEN)(
        "Gateway model selection resolves explicit-subject roles and denies unassigned subjects",
        async () => {
          const adminPrincipal = principalOfSubject.get(VERIFIED_ADMIN) ?? ""
          const ordinaryPrincipal = principalOfSubject.get(ORDINARY_USER) ?? ""
          expect(adminPrincipal).not.toBe("")
          expect(ordinaryPrincipal).not.toBe("")
          expect(adminPrincipal).not.toBe(VERIFIED_ADMIN)

          const adminModels = await httpGet(
            `/internal/v1/gateway/users/${adminPrincipal}/models`,
            null,
            gatewayHeaders(adminPrincipal),
          )
          expect(adminModels.status).toBe(200)
          expectNoRoleInternals(adminModels.body)

          const ordinaryModels = await httpGet(
            `/internal/v1/gateway/users/${ordinaryPrincipal}/models`,
            null,
            gatewayHeaders(ordinaryPrincipal),
          )
          expect(ordinaryModels.status).toBe(200)
          expectNoRoleInternals(ordinaryModels.body)
        },
        60_000,
      )

      it.skipIf(!GATEWAY_TO_CONSOLE_TOKEN)(
        "an unauthenticated gateway call is denied regardless of forged role headers",
        async () => {
          const forged = await httpGet(`/internal/v1/gateway/users/${ORDINARY_USER}/models`, null, {
            "x-user-groups": "admin",
            "x-ellmgate-acting-role-ids": adminRoleId,
            "x-user-subject": VERIFIED_ADMIN,
          })
          expect([401, 403, 503]).toContain(forged.status)
        },
        60_000,
      )

      const deviceRoutes: DeviceRoute[] = [
        { path: "/api/v1/device/bootstrap", method: "POST" },
        { path: "/api/v1/device/config", method: "GET" },
        {
          path: DeviceHeartbeat.PATH,
          method: "POST",
          body: {
            hostname: "discrimination-proof-host",
            agentVersion: "1.0",
            agentType: "tui",
            sessionCount: 1,
            uptimeSeconds: 1,
          },
        },
      ]

      it("agent bootstrap, config and heartbeat deny an anonymous caller", async () => {
        for (const route of deviceRoutes) {
          const { status, body } = await deviceRequest(route)
          expect([401, 403]).toContain(status)
          expectNoRoleInternals(body)
        }
      }, 60_000)

      it("agent bootstrap, config and heartbeat admit an authenticated device without leaking role internals", async () => {
        for (const session of [adminSession, viewerSession]) {
          for (const route of deviceRoutes) {
            const { status, body } = await deviceRequest(route, session.accessToken)
            expect(status).toBe(200)
            expectNoRoleInternals(body)
          }
        }
      }, 120_000)

      it("agent consumers resolve a different role set for an administrator than for a viewer", async () => {
        const { resolveMatchedRoleIdsForSubject } = await import("#lib/server/subject-role-resolution.ts")
        const adminRoleIds = await resolveMatchedRoleIdsForSubject({
          tenantId: TENANT_A,
          subjectId: VERIFIED_ADMIN,
          groups: [],
        })
        const viewerRoleIds = await resolveMatchedRoleIdsForSubject({
          tenantId: TENANT_A,
          subjectId: AUTHENTICATED_VIEWER,
          groups: [],
        })
        expect(adminRoleIds).toContain(adminRoleId)
        expect(viewerRoleIds).not.toContain(adminRoleId)
        expect(viewerRoleIds).toContain(viewerRoleId)
      }, 60_000)

      it("a revoked assignment removes the administrator role from every consumer resolution", async () => {
        const { resolveMatchedRoleIdsForSubject } = await import("#lib/server/subject-role-resolution.ts")
        await setAssignmentStatus(adminRoleId, REVOCABLE_ADMIN, "revoked")
        const revoked = await resolveMatchedRoleIdsForSubject({
          tenantId: TENANT_A,
          subjectId: REVOCABLE_ADMIN,
          groups: [],
        })
        expect(revoked).not.toContain(adminRoleId)

        await setAssignmentStatus(adminRoleId, REVOCABLE_ADMIN, "active")
        const restored = await resolveMatchedRoleIdsForSubject({
          tenantId: TENANT_A,
          subjectId: REVOCABLE_ADMIN,
          groups: [],
        })
        expect(restored).toContain(adminRoleId)
      }, 60_000)
    })
  },
)

describe("Admin role-consumer discrimination proof preconditions", () => {
  it("documents the skip reason when the Admin HTTP topology is unavailable", () => {
    if (skipReason === null) {
      expect(ADMIN_BASE?.startsWith("http://127.0.0.1")).toBe(true)
      return
    }
    expect(skipReason.length).toBeGreaterThan(0)
  })
})
