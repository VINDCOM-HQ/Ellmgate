import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

import * as __actualEnv from "#runtime-env"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()
mock.module("#runtime-env", () => ({ ...__actualEnv, env: () => ({}) }))

const { memoryConfigTable, userMemoryTable, userTable } = await import("#schema")

const TENANT = "11110000-0000-4000-8000-000000000001"

let authenticated = true
let memoryConfigRow: { personalisationEnabled: boolean; maxMemoriesPerUser: number } | null = null
const inserted: Array<Record<string, unknown>> = []

function rowsFor(table: unknown): unknown[] {
  if (table === userTable) return [{ id: "user-1" }]
  if (table === memoryConfigTable) return memoryConfigRow ? [memoryConfigRow] : []
  if (table === userMemoryTable)
    return inserted.map((row, index) => ({ id: `memory-${index}`, createdAt: new Date(), ...row }))
  return []
}

function query(table: unknown) {
  const rows = rowsFor(table)
  const chain = {
    where: () => chain,
    orderBy: async () => rows,
    limit: async () => rows,
    then: (resolve: (value: unknown[]) => unknown) => resolve(rows),
  }
  return chain
}

mock.module("#db", () => ({
  db: () => ({
    select: () => ({ from: (table: unknown) => query(table) }),
    insert: () => ({
      values: (values: Record<string, unknown>) => ({
        returning: async () => {
          inserted.push(values)
          return [{ id: `memory-${inserted.length}` }]
        },
      }),
    }),
    delete: () => ({ where: async () => undefined }),
  }),
}))

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    if (!authenticated) throw new ApiError(401, "Unauthorized")
    return { tenantId: TENANT, userId: "idp-user", subjectSpace: "idp" }
  },
}))

const { POST } = await import("./+server")
const { MemoryService, PERSONALISATION_DISABLED_MESSAGE, PersonalisationDisabledError } = await import(
  "#lib/server/memory-service.ts"
)

function post(body: unknown) {
  return POST({
    request: new Request("http://localhost/api/v1/user-memory", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  } as never)
}

const ENTRY = { content: "Prefers short answers.", category: "preference", confidence: 0.9 }

beforeEach(() => {
  authenticated = true
  memoryConfigRow = null
  inserted.length = 0
})

describe("POST /api/v1/user-memory personalisation gate", () => {
  it("refuses with 403 and writes nothing when the organisation has no memory settings", async () => {
    const response = await post(ENTRY)
    expect(response.status).toBe(403)
    expect(((await response.json()) as { error: { message: string } }).error.message).toBe(
      PERSONALISATION_DISABLED_MESSAGE,
    )
    expect(inserted).toEqual([])
  })

  it("refuses with 403 and writes nothing when personalisation is turned off", async () => {
    memoryConfigRow = { personalisationEnabled: false, maxMemoriesPerUser: 100 }
    const response = await post(ENTRY)
    expect(response.status).toBe(403)
    expect(inserted).toEqual([])
  })

  it("writes the memory when personalisation is turned on", async () => {
    memoryConfigRow = { personalisationEnabled: true, maxMemoriesPerUser: 100 }
    const response = await post(ENTRY)
    expect(response.status).toBe(201)
    expect(inserted).toHaveLength(1)
    expect(inserted[0]).toMatchObject({ tenantId: TENANT, userId: "user-1", source: "explicit" })
  })

  it("refuses an unauthenticated request before touching memory", async () => {
    authenticated = false
    const response = await post(ENTRY)
    expect(response.status).toBe(401)
    expect(inserted).toEqual([])
  })
})

describe("MemoryService.ingestMemory personalisation gate", () => {
  it("throws for every caller while personalisation is off", async () => {
    memoryConfigRow = { personalisationEnabled: false, maxMemoriesPerUser: 100 }
    await expect(
      MemoryService.ingestMemory(TENANT, "user-1", { ...ENTRY, category: "context", source: "session_summary" }),
    ).rejects.toBeInstanceOf(PersonalisationDisabledError)
    expect(inserted).toEqual([])
  })
})
