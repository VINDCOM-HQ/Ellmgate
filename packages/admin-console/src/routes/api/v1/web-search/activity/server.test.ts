import { beforeEach, describe, expect, mock, test } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"
import type { SQL } from "drizzle-orm"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT_A = "11110000-0000-4000-8000-000000000001"
const TENANT_B = "22220000-0000-4000-8000-000000000002"

type AuthMode = "admin" | "unauthenticated" | "forbidden"

let authMode: AuthMode = "admin"
const requiredPermissions: string[] = []
const transactionTenants: string[] = []
const pageRequests: Array<{ limit: number; params: unknown[] }> = []
let storedRows: Array<Record<string, unknown>> = []

const dialect = new PgDialect()

function renderParams(condition: SQL | undefined): unknown[] {
  return condition ? dialect.sqlToQuery(condition).params : []
}

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async (_request: Request, permission: string) => {
    requiredPermissions.push(permission)
    if (authMode === "unauthenticated") throw new ApiError(401, "Unauthorized")
    if (authMode === "forbidden") throw new ApiError(403, "Forbidden")
    return { tenantId: TENANT_A, userId: "admin-user" }
  },
}))

mock.module("#db", () => ({
  db: () => {
    throw new Error("activity must be read inside a tenant transaction")
  },
  withTenantDbTransaction: async (tenantId: string, run: (tx: unknown) => Promise<unknown>) => {
    transactionTenants.push(tenantId)
    return run({
      select: () => ({
        from: () => ({
          where: (condition: SQL | undefined) => ({
            orderBy: () => ({
              limit: async (limit: number) => {
                pageRequests.push({ limit, params: renderParams(condition) })
                return storedRows.slice(0, limit)
              },
            }),
          }),
        }),
      }),
    })
  },
}))

const { GET } = await import("./+server")

type GetEvent = Parameters<typeof GET>[0]

function callGet(search = ""): Promise<Response> {
  const url = new URL(`http://admin.test/api/v1/web-search/activity${search}`)
  return Promise.resolve(GET({ request: new Request(url), url } as unknown as GetEvent))
}

function row(index: number): Record<string, unknown> {
  const second = String(10 - index).padStart(2, "0")
  return {
    id: `e0000000-0000-4000-8000-00000000000${index}`,
    occurredAt: new Date(`2026-09-26T01:02:${second}.000Z`),
    position: `2026-09-26T01:02:${second}.000000Z`,
    userSubject: "user-123",
    kind: "search",
    outcome: "allowed",
    host: "docs.example.com",
    query: null,
    category: "general",
    resultCount: 8,
    withheldCount: 2,
    detail: null,
  }
}

beforeEach(() => {
  authMode = "admin"
  requiredPermissions.length = 0
  transactionTenants.length = 0
  pageRequests.length = 0
  storedRows = []
})

describe("GET /api/v1/web-search/activity", () => {
  test("rejects an unauthenticated request", async () => {
    authMode = "unauthenticated"
    const response = await callGet()
    expect(response.status).toBe(401)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(transactionTenants).toEqual([])
  })

  test("rejects a user without the admin permission", async () => {
    authMode = "forbidden"
    const response = await callGet()
    expect(response.status).toBe(403)
    expect(transactionTenants).toEqual([])
  })

  test("requires the admin permission", async () => {
    await callGet()
    expect(requiredPermissions).toEqual([["manage_ai", "view_configuration"]])
  })

  test("returns the newest page of the admin's own tenant as a list with no-store", async () => {
    storedRows = [row(1)]
    const response = await callGet()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = await response.json()
    expect(Array.isArray(body.data)).toBe(true)
    expect(body.nextCursor).toBeNull()
    expect(body.data[0]).toMatchObject({ occurredAt: "2026-09-26T01:02:09.000Z", host: "docs.example.com" })
    expect(body.data[0]).not.toHaveProperty("position")
    expect(transactionTenants).toEqual([TENANT_A])
    expect(pageRequests[0]?.limit).toBe(26)
    expect(pageRequests[0]?.params).toContain(TENANT_A)
  })

  test("pages by cursor, carrying the last row's position into the next query", async () => {
    storedRows = [row(1), row(2), row(3)]
    const first = await (await callGet("?limit=2")).json()
    expect(first.data).toHaveLength(2)
    expect(typeof first.nextCursor).toBe("string")
    storedRows = [row(3)]
    const second = await (await callGet(`?limit=2&cursor=${first.nextCursor}`)).json()
    expect(second.data).toHaveLength(1)
    expect(second.nextCursor).toBeNull()
    expect(pageRequests[1]?.params).toContain("2026-09-26T01:02:08.000000Z")
    expect(pageRequests[1]?.params).toContain("e0000000-0000-4000-8000-000000000002")
  })

  test("binds a cursor to its filter, so a cursor from another filter is refused", async () => {
    storedRows = [row(1), row(2)]
    const first = await (await callGet("?limit=1&kind=search")).json()
    const response = await callGet(`?limit=1&kind=fetch&cursor=${first.nextCursor}`)
    expect(response.status).toBe(400)
  })

  test("filters by kind and outcome", async () => {
    await callGet("?kind=fetch&outcome=would_block")
    expect(pageRequests[0]?.params).toContain("fetch")
    expect(pageRequests[0]?.params).toContain("would_block")
  })

  test("refuses to read another tenant's events by naming it", async () => {
    const response = await callGet(`?tenantId=${TENANT_B}`)
    expect(response.status).toBe(400)
    expect(transactionTenants).toEqual([])
  })

  test.each([
    "?kind=download",
    "?outcome=maybe",
    "?kind=",
    "?limit=0",
    "?limit=101",
    "?limit=abc",
    "?page=2",
    "?pageSize=10",
    "?offset=25",
    "?cursor=not*a*cursor",
  ])("rejects the invalid query %p", async (search) => {
    const response = await callGet(search)
    expect(response.status).toBe(400)
    expect(transactionTenants).toEqual([])
  })
})
