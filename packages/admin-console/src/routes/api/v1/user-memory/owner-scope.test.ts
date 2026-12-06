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
import * as actualAuth from "#lib/server/auth.ts"
import * as actualAudit from "#lib/server/audit.ts"
import * as actualMemoryService from "#lib/server/memory-service.ts"

const PATH = "/api/v1/user-memory"
const OTHER_SUBJECT = "b3000000-0000-4000-8000-000000000003"
const HOME_ROW_ID = "u1000000-0000-4000-8000-000000000001"

const access = createAccessSimulator()
const fake = createFakeDb({
  user: [
    { id: HOME_ROW_ID, tenantId: HOME_TENANT_ID, entraObjectId: MEMBER_USER_ID, idpUserId: MEMBER_USER_ID },
    { id: "u3000000-0000-4000-8000-000000000003", tenantId: HOME_TENANT_ID, entraObjectId: OTHER_SUBJECT, idpUserId: OTHER_SUBJECT },
    { id: "u9000000-0000-4000-8000-000000000009", tenantId: FOREIGN_TENANT_ID, entraObjectId: MEMBER_USER_ID, idpUserId: MEMBER_USER_ID },
  ],
})
const memoryCalls: Array<{ operation: string; tenantId: string; userId: string }> = []

mock.module("#lib/server/auth.ts", () => ({ ...actualAuth, requireAuth: access.requireAuth }))
mock.module("#lib/server/audit.ts", () => ({ ...actualAudit, auditLog: async () => undefined }))
mock.module("#db", () => ({ db: fake.db }))
mock.module("#lib/server/memory-service.ts", () => ({
  ...actualMemoryService,
  MemoryService: {
    ...actualMemoryService.MemoryService,
    listMemories: async (tenantId: string, userId: string) => {
      memoryCalls.push({ operation: "list", tenantId, userId })
      return []
    },
    clearMemories: async (tenantId: string, userId: string) => {
      memoryCalls.push({ operation: "clear", tenantId, userId })
    },
    ingestMemory: async (tenantId: string, userId: string) => {
      memoryCalls.push({ operation: "ingest", tenantId, userId })
      return "m1000000-0000-4000-8000-000000000001"
    },
  },
}))

const { GET, POST, DELETE } = await import("./+server")

const event = (method: string, search = "", body?: unknown) =>
  routeEvent(`http://localhost${PATH}${search}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

beforeEach(() => {
  memoryCalls.length = 0
  access.signIn(principal())
})

describe("/api/v1/user-memory owner scope", () => {
  it("lists, adds and clears only the caller's own memories in the caller's tenant", async () => {
    expect((await GET(event("GET", `?userId=${OTHER_SUBJECT}`))).status).toBe(400)
    expect((await GET(event("GET"))).status).toBe(200)
    expect(
      (
        await POST(
          event("POST", "", {
            content: "Prefers metric units",
            category: "preference",
            userId: OTHER_SUBJECT,
            tenantId: FOREIGN_TENANT_ID,
          }),
        )
      ).status,
    ).toBe(201)
    expect((await DELETE(event("DELETE", `?userId=${OTHER_SUBJECT}`))).status).toBe(204)
    expect(memoryCalls.map((call) => call.operation)).toEqual(["list", "ingest", "list", "clear"])
    expect(memoryCalls.every((call) => call.tenantId === HOME_TENANT_ID && call.userId === HOME_ROW_ID)).toBe(true)
  })
})
