import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"
let authenticated = true
const rows = [
  { id: "p2000000-0000-4000-8000-000000000002", tenantId: TENANT, name: "zeta", createdAt: new Date("2026-11-02") },
  { id: "p1000000-0000-4000-8000-000000000001", tenantId: TENANT, name: "alpha", createdAt: new Date("2026-11-01") },
]

import * as actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: async () => {
    if (!authenticated) throw new ApiError(401, "Unauthorized")
    return { tenantId: TENANT, userId: "u1" }
  },
}))
mock.module("#db", () => ({
  db: () => ({ select: () => ({ from: () => ({ where: async () => rows }) }) }),
}))

const { GET } = await import("./+server")

const list = (query = "") =>
  GET({
    request: new Request(`http://localhost/api/v1/policies${query}`),
    url: new URL(`http://localhost/api/v1/policies${query}`),
  } as never) as Promise<Response>

describe("GET /api/v1/policies", () => {
  beforeEach(() => {
    authenticated = true
  })

  it("answers 401 without authentication", async () => {
    authenticated = false
    expect((await list()).status).toBe(401)
  })

  it("pages by cursor in name order and ends with a null cursor", async () => {
    const first = await (await list("?limit=1")).json()
    expect(first.data.map((row: { name: string }) => row.name)).toEqual(["alpha"])
    const second = await (await list(`?limit=1&cursor=${first.nextCursor}`)).json()
    expect(second.data.map((row: { name: string }) => row.name)).toEqual(["zeta"])
    expect(second.nextCursor).toBeNull()
  })

  it.each([["?limit=0"], ["?limit=501"], ["?offset=1"], ["?cursor=%21"]])("refuses %s with 400", async (query) => {
    expect((await list(query)).status).toBe(400)
  })
})
