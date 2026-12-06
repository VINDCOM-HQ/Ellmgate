import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  MEMBER_USER_ID,
  createAccessSimulator,
  createFakeDb,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualAudit from "#lib/server/audit.ts"
import * as actualMemoryService from "#lib/server/memory-service.ts"

const PATH = "/api/v1/user-memory-profile"
const OTHER_SUBJECT = "b3000000-0000-4000-8000-000000000003"
const HOME_ROW_ID = "u1000000-0000-4000-8000-000000000001"
const OTHER_ROW_ID = "u3000000-0000-4000-8000-000000000003"
const FOREIGN_ROW_ID = "u9000000-0000-4000-8000-000000000009"

const access = createAccessSimulator()
const fake = createFakeDb({
  user: [
    { id: HOME_ROW_ID, tenantId: HOME_TENANT_ID, entraObjectId: MEMBER_USER_ID, idpUserId: MEMBER_USER_ID },
    { id: OTHER_ROW_ID, tenantId: HOME_TENANT_ID, entraObjectId: OTHER_SUBJECT, idpUserId: OTHER_SUBJECT },
    { id: FOREIGN_ROW_ID, tenantId: FOREIGN_TENANT_ID, entraObjectId: MEMBER_USER_ID, idpUserId: MEMBER_USER_ID },
  ],
})
const profileReads: Array<{ tenantId: string; userId: string }> = []
const profileWrites: Array<{ tenantId: string; userId: string; body: unknown }> = []

mock.module("#lib/server/auth.ts", () => ({ ...actualAuth, requireAuth: access.requireAuth }))
mock.module("#lib/server/audit.ts", () => ({ ...actualAudit, auditLog: async () => undefined }))
mock.module("#db", () => ({ db: fake.db }))
mock.module("#lib/server/memory-service.ts", () => ({
  ...actualMemoryService,
  MemoryService: {
    ...actualMemoryService.MemoryService,
    getProfile: async (tenantId: string, userId: string) => {
      profileReads.push({ tenantId, userId })
      return null
    },
    upsertProfile: async (tenantId: string, userId: string, body: Record<string, unknown>) => {
      profileWrites.push({ tenantId, userId, body })
      return {
        id: "p1000000-0000-4000-8000-000000000001",
        expertiseLevel: null,
        preferredResponseStyle: null,
        domainKeywords: [],
        ...body,
      }
    },
  },
}))

const { GET, PATCH } = await import("./+server")

const read = () => GET(routeEvent(`http://localhost${PATH}`, { method: "GET" }))
const update = (body: unknown) =>
  PATCH(
    routeEvent(`http://localhost${PATH}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  )

beforeEach(() => {
  profileReads.length = 0
  profileWrites.length = 0
  access.signIn(principal())
})

describe("/api/v1/user-memory-profile", () => {
  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await read()).status).toBe(401)
    expect((await update({ domainKeywords: ["rust"] })).status).toBe(401)
    expect(profileWrites).toEqual([])
  })

  it("requires a CSRF token for PATCH", () => {
    expect(requiresCsrfCheck(PATH, "PATCH")).toBe(true)
  })

  it("reads and writes only the caller's own profile in the caller's tenant", async () => {
    expect((await read()).status).toBe(200)
    const smuggled = await update({ domainKeywords: ["rust"], userId: OTHER_SUBJECT, tenantId: FOREIGN_TENANT_ID })
    expect(smuggled.status).toBe(400)
    expect(profileWrites).toEqual([])
    const response = await update({ domainKeywords: ["rust"] })
    expect(response.status).toBe(200)
    expect(profileReads.every((call) => call.tenantId === HOME_TENANT_ID && call.userId === HOME_ROW_ID)).toBe(true)
    expect(profileWrites.map((call) => ({ tenantId: call.tenantId, userId: call.userId }))).toEqual([
      { tenantId: HOME_TENANT_ID, userId: HOME_ROW_ID },
    ])
  })

  it("answers 404 to a PATCH from a caller with no user row in this tenant", async () => {
    access.signIn(principal({ userId: "b8000000-0000-4000-8000-000000000008" }))
    expect((await update({ domainKeywords: ["rust"] })).status).toBe(404)
    expect(profileWrites).toEqual([])
  })

  it("answers 400 to an invalid body", async () => {
    for (const body of [
      { domainKeywords: "rust" },
      { expertiseLevel: "wizard" },
      { workingPatterns: { timezone: "UTC" } },
    ]) {
      expect((await update(body)).status).toBe(400)
    }
    expect(profileWrites).toEqual([])
  })
})
