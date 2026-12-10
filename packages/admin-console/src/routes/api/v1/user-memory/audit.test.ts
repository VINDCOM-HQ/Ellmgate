import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"
const DB_USER_ID = "22220000-0000-4000-8000-000000000002"
const MEMORY_ID = "33330000-0000-4000-8000-000000000003"
const PROFILE_ID = "44440000-0000-4000-8000-000000000004"
const SECRET_CONTENT = "My bank PIN is 4242 and I work on Project Nightjar"

type AuditCall = { resource?: string; resourceId?: string; action?: string; details?: Record<string, unknown> }

let authenticated = true
const audits: AuditCall[] = []
const calls: string[] = []

const profileFixture = (overrides: Record<string, unknown> = {}) => ({
  id: PROFILE_ID,
  tenantId: TENANT,
  userId: DB_USER_ID,
  expertiseLevel: "mid",
  preferredResponseStyle: "concise",
  domainKeywords: ["kubernetes", "nightjar"],
  totalSessions: 3,
  lastSessionAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
})

const profiles: { before: ReturnType<typeof profileFixture> | null } = { before: null }

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [{ id: DB_USER_ID }] }) }),
    }),
  }),
}))

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    if (!authenticated) throw new ApiError(401, "Unauthorized")
    return {
      tenantId: TENANT,
      userId: "idp-user",
      subjectSpace: "idp",
      email: "user@corp.example",
      roles: [],
      session: null,
    }
  },
}))

mock.module("#lib/server/memory-service.ts", () => ({
  MemoryService: {
    ingestMemory: async () => {
      calls.push("ingest")
      return MEMORY_ID
    },
    listMemories: async () => [{ id: "m1" }, { id: "m2" }, { id: "m3" }],
    clearMemories: async () => {
      calls.push("clear")
    },
    getProfile: async () => profiles.before,
    upsertProfile: async (_tenantId: string, _userId: string, updates: Record<string, unknown>) =>
      profileFixture({ ...(profiles.before ?? {}), ...updates }),
  },
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, _status: number, options?: AuditCall) => {
    audits.push({ ...options })
  },
}))

const memory = await import("./+server")
const profile = await import("../user-memory-profile/+server")

const jsonRequest = (method: string, body?: unknown) =>
  ({
    request: new Request("http://localhost/api/v1/user-memory", {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  }) as never

beforeEach(() => {
  authenticated = true
  audits.length = 0
  calls.length = 0
  profiles.before = null
})

describe("user memory audit", () => {
  it("audits an explicit memory with its metadata but never its content", async () => {
    const res = await memory.POST(jsonRequest("POST", { content: SECRET_CONTENT, category: "preference" }))
    expect(res.status).toBe(201)
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      resource: "user_memory",
      resourceId: MEMORY_ID,
      action: "memory.create",
      details: {
        contentLength: SECRET_CONTENT.length,
        change: { v: 1, fields: ["content", "category", "source", "confidence"], masked: ["content", "category", "source", "confidence"] },
      },
    })
    const serialised = JSON.stringify(audits)
    expect(serialised).not.toContain("4242")
    expect(serialised).not.toContain("Nightjar")
  })

  it("audits clearing all memories with the count removed", async () => {
    const res = await memory.DELETE(jsonRequest("DELETE"))
    expect(res.status).toBe(204)
    expect(calls).toEqual(["clear"])
    expect(audits[0]).toMatchObject({
      resource: "user_memory",
      resourceId: DB_USER_ID,
      action: "memory.clear",
      details: { clearedCount: 3, change: { v: 1, fields: ["memories"], masked: ["memories"] } },
    })
  })

  it("audits a profile update by field name and only a keyword count", async () => {
    profiles.before = profileFixture()
    const res = await profile.PATCH(jsonRequest("PATCH", { expertiseLevel: "senior", domainKeywords: ["a", "b", "c"] }))
    expect(res.status).toBe(200)
    expect(audits[0]).toMatchObject({
      resource: "user_behaviour_profile",
      resourceId: PROFILE_ID,
      action: "profile.update",
      details: {
        domainKeywordCount: 3,
        change: { v: 1, fields: ["expertiseLevel", "domainKeywords"], masked: ["expertiseLevel", "domainKeywords"] },
      },
    })
    expect(JSON.stringify(audits)).not.toContain("nightjar")
  })

  it("writes no audit for an unauthenticated caller", async () => {
    authenticated = false
    expect((await memory.POST(jsonRequest("POST", { content: "x" }))).status).toBe(401)
    expect((await memory.DELETE(jsonRequest("DELETE"))).status).toBe(401)
    expect((await profile.PATCH(jsonRequest("PATCH", { expertiseLevel: "senior" }))).status).toBe(401)
    expect(audits).toEqual([])
  })
})
