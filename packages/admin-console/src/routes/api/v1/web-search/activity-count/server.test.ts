import { beforeEach, describe, expect, mock, test } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT_A = "11110000-0000-4000-8000-000000000001"
const TENANT_B = "22220000-0000-4000-8000-000000000002"

type AuthMode = "admin" | "unauthenticated" | "forbidden"

let authMode: AuthMode = "admin"
const transactionTenants: string[] = []
let storedTotal = 0
const countLimits: number[] = []

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (authMode === "unauthenticated") throw new ApiError(401, "Unauthorized")
    if (authMode === "forbidden") throw new ApiError(403, "Forbidden")
    return { tenantId: TENANT_A, userId: "admin-user" }
  },
}))

mock.module("#db", () => ({
  db: () => {
    throw new Error("the count must be read inside a tenant transaction")
  },
  withTenantDbTransaction: async (tenantId: string, run: (tx: unknown) => Promise<unknown>) => {
    transactionTenants.push(tenantId)
    return run({
      select: (fields: Record<string, unknown>) => ({
        from: () => ({
          then: (resolve: (rows: Array<{ value: number }>) => unknown) => {
            const limit = countLimits.at(-1) ?? Number.POSITIVE_INFINITY
            return resolve([{ value: Math.min(storedTotal, limit) }])
          },
          where: () => ({
            limit: (limit: number) => {
              if (Object.keys(fields).length === 1 && "id" in fields) countLimits.push(limit)
              return { as: () => ({}) }
            },
          }),
        }),
      }),
    })
  },
}))

const { GET } = await import("./+server")

type GetEvent = Parameters<typeof GET>[0]

function callGet(search = ""): Promise<Response> {
  const url = new URL(`http://admin.test/api/v1/web-search/activity-count${search}`)
  return Promise.resolve(GET({ request: new Request(url), url } as unknown as GetEvent))
}

beforeEach(() => {
  authMode = "admin"
  transactionTenants.length = 0
  storedTotal = 0
  countLimits.length = 0
})

describe("GET /api/v1/web-search/activity-count", () => {
  test("answers 401 without a session and 403 without the admin permission", async () => {
    authMode = "unauthenticated"
    expect((await callGet()).status).toBe(401)
    authMode = "forbidden"
    expect((await callGet()).status).toBe(403)
    expect(transactionTenants).toEqual([])
  })

  test("counts the admin's own tenant with no-store", async () => {
    storedTotal = 3
    const response = await callGet("?kind=search")
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ data: { total: 3, totalCapped: false } })
    expect(transactionTenants).toEqual([TENANT_A])
  })

  test("stops counting at 10,000 matching events and says the total is capped", async () => {
    storedTotal = 250_000
    const { data } = await (await callGet()).json()
    expect(countLimits).toEqual([10_001])
    expect(data).toEqual({ total: 10_000, totalCapped: true })
  })

  test("reports an exact total of exactly 10,000 as not capped", async () => {
    storedTotal = 10_000
    expect((await (await callGet()).json()).data).toEqual({ total: 10_000, totalCapped: false })
  })

  test.each([`?tenantId=${TENANT_B}`, "?kind=download", "?outcome=maybe", "?limit=10", "?cursor=abc"])(
    "rejects the invalid query %p",
    async (search) => {
      expect((await callGet(search)).status).toBe(400)
      expect(transactionTenants).toEqual([])
    },
  )
})
