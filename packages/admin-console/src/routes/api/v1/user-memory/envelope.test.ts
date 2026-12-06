import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"
const DB_USER_ID = "22220000-0000-4000-8000-000000000002"
const MEMORY_ID = "33330000-0000-4000-8000-000000000003"

let authenticated = true
let provisioned = true
const profileQueries: Array<{ tenantId: string; userId: string }> = []

const storedProfile = { id: "p1", expertiseLevel: "mid", domainKeywords: [] }

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => (provisioned ? [{ id: DB_USER_ID }] : []) }) }),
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
    ingestMemory: async () => MEMORY_ID,
    listMemories: async () => [
      { id: "m1", createdAt: "2026-11-02T00:00:00.000Z" },
      { id: "m2", createdAt: "2026-11-01T00:00:00.000Z" },
      { id: "m3", createdAt: "2026-11-03T00:00:00.000Z" },
    ],
    clearMemories: async () => undefined,
    getProfile: async (tenantId: string, userId: string) => {
      profileQueries.push({ tenantId, userId })
      return storedProfile
    },
    upsertProfile: async (_tenantId: string, _userId: string, updates: Record<string, unknown>) => ({
      ...storedProfile,
      ...updates,
    }),
  },
}))

mock.module("#lib/server/audit.ts", () => ({ auditLog: async () => undefined }))

const memory = await import("./+server")
const profile = await import("../user-memory-profile/+server")

const event = (path: string, method: string, body?: unknown) =>
  ({
    url: new URL(`http://localhost${path}`),
    request: new Request(`http://localhost${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  }) as never

beforeEach(() => {
  authenticated = true
  provisioned = true
  profileQueries.length = 0
})

describe("/api/v1/user-memory envelopes", () => {
  it("requires a CSRF token for writes", () => {
    expect(requiresCsrfCheck("/api/v1/user-memory", "POST")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/user-memory", "DELETE")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/user-memory-profile", "PATCH")).toBe(true)
  })

  it("answers 401 to every method without a session", async () => {
    authenticated = false
    expect((await memory.GET(event("/api/v1/user-memory", "GET"))).status).toBe(401)
    expect((await profile.GET(event("/api/v1/user-memory-profile", "GET"))).status).toBe(401)
    expect((await profile.PATCH(event("/api/v1/user-memory-profile", "PATCH", {}))).status).toBe(401)
  })

  it("lists memories newest first as a cursor page", async () => {
    const response = await memory.GET(event("/api/v1/user-memory", "GET"))
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = await response.json()
    expect(body.data.map((entry: { id: string }) => entry.id)).toEqual(["m3", "m1", "m2"])
    expect(body.nextCursor).toBeNull()
  })

  it("follows nextCursor to the end of the list", async () => {
    const first = await (await memory.GET(event("/api/v1/user-memory?limit=2", "GET"))).json()
    expect(first.data.map((entry: { id: string }) => entry.id)).toEqual(["m3", "m1"])
    expect(typeof first.nextCursor).toBe("string")
    const second = await (
      await memory.GET(event(`/api/v1/user-memory?limit=2&cursor=${first.nextCursor}`, "GET"))
    ).json()
    expect(second).toEqual({ data: [{ id: "m2", createdAt: "2026-11-01T00:00:00.000Z" }], nextCursor: null })
  })

  it.each([
    ["a limit above the maximum", "?limit=501"],
    ["a zero limit", "?limit=0"],
    ["an offset", "?offset=10"],
    ["a cursor from another list", "?cursor=eyJ2IjoxLCJrIjoicG9saWNpZXMiLCJwIjpbIngiLCJ5Il19"],
  ])("rejects %s with 400", async (_label, query) => {
    expect((await memory.GET(event(`/api/v1/user-memory${query}`, "GET"))).status).toBe(400)
  })

  it("lists an empty page for a caller with no user row", async () => {
    provisioned = false
    const response = await memory.GET(event("/api/v1/user-memory", "GET"))
    expect(await response.json()).toEqual({ data: [], nextCursor: null })
  })

  it("creates a memory with 201 and the id in a data envelope", async () => {
    const response = await memory.POST(event("/api/v1/user-memory", "POST", { content: "Prefers TypeScript" }))
    expect(response.status).toBe(201)
    expect(response.headers.get("Location")).toBe(`/api/v1/user-memory/${MEMORY_ID}`)
    expect(await response.json()).toEqual({ data: { id: MEMORY_ID } })
  })

  it("answers 400 to an invalid memory", async () => {
    expect((await memory.POST(event("/api/v1/user-memory", "POST", { content: 7 }))).status).toBe(400)
  })

  it("clears memories with 204 and no body, also when there is nothing to clear", async () => {
    const cleared = await memory.DELETE(event("/api/v1/user-memory", "DELETE"))
    expect(cleared.status).toBe(204)
    expect(await cleared.text()).toBe("")
    provisioned = false
    expect((await memory.DELETE(event("/api/v1/user-memory", "DELETE"))).status).toBe(204)
  })

  it("reads only the caller's own profile in a data envelope", async () => {
    const response = await profile.GET(event("/api/v1/user-memory-profile", "GET"))
    expect(await response.json()).toEqual({ data: storedProfile })
    expect(profileQueries).toEqual([{ tenantId: TENANT, userId: DB_USER_ID }])
  })

  it("answers a null profile in a data envelope for a caller with no user row", async () => {
    provisioned = false
    const response = await profile.GET(event("/api/v1/user-memory-profile", "GET"))
    expect(await response.json()).toEqual({ data: null })
  })

  it("updates the profile with PATCH and has no PUT handler", async () => {
    expect((profile as Record<string, unknown>).PUT).toBeUndefined()
    const response = await profile.PATCH(event("/api/v1/user-memory-profile", "PATCH", { expertiseLevel: "senior" }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { ...storedProfile, expertiseLevel: "senior" } })
  })

  it("answers 400 to an invalid profile update", async () => {
    const response = await profile.PATCH(event("/api/v1/user-memory-profile", "PATCH", { domainKeywords: "x" }))
    expect(response.status).toBe(400)
  })
})
