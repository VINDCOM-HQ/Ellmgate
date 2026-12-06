import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"
let authenticated = true
const scopes: Array<string | null> = []
const summaries = [
  { id: "e1000000-0000-4000-8000-000000000001", createdAt: "2026-11-01T00:00:00.000Z" },
  { id: "e2000000-0000-4000-8000-000000000002", createdAt: "2026-11-02T00:00:00.000Z" },
]

import * as actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: async () => {
    if (!authenticated) throw new ApiError(401, "Unauthorized")
    return { tenantId: TENANT, userId: "u1" }
  },
}))
import * as actualHttp from "#lib/server/session-export/http.ts"
mock.module("#lib/server/session-export/http.ts", () => ({
  ...actualHttp,
  buildContext: async () => ({}),
}))
import * as actualService from "#lib/server/session-export/service.ts"
mock.module("#lib/server/session-export/service.ts", () => ({
  ...actualService,
  listExports: async (_ctx: unknown, scope: string | null) => {
    scopes.push(scope)
    if (scope === "all") throw new ApiError(403, "Only administrators can list every session export")
    return summaries
  },
}))

const { GET } = await import("./+server")

const list = (query = "") =>
  GET({
    request: new Request(`http://localhost/api/v1/session-exports${query}`),
    url: new URL(`http://localhost/api/v1/session-exports${query}`),
  } as never) as Promise<Response>

describe("GET /api/v1/session-exports", () => {
  beforeEach(() => {
    authenticated = true
    scopes.length = 0
  })

  it("answers 401 without authentication", async () => {
    authenticated = false
    expect((await list()).status).toBe(401)
  })

  it("passes the 403 for another scope through", async () => {
    expect((await list("?scope=all")).status).toBe(403)
  })

  it("pages newest first by cursor and ends with a null cursor", async () => {
    const first = await (await list("?scope=mine&limit=1")).json()
    expect(first.data.map((row: { id: string }) => row.id)).toEqual(["e2000000-0000-4000-8000-000000000002"])
    const second = await (await list(`?scope=mine&limit=1&cursor=${first.nextCursor}`)).json()
    expect(second.data.map((row: { id: string }) => row.id)).toEqual(["e1000000-0000-4000-8000-000000000001"])
    expect(second.nextCursor).toBeNull()
    expect(scopes).toEqual(["mine", "mine"])
  })

  it("refuses a cursor minted for another scope", async () => {
    const first = await (await list("?scope=mine&limit=1")).json()
    expect((await list(`?scope=shared&limit=1&cursor=${first.nextCursor}`)).status).toBe(400)
  })

  it.each([["?limit=0"], ["?limit=201"], ["?offset=1"], ["?cursor=%21"]])("refuses %s with 400", async (query) => {
    expect((await list(query)).status).toBe(400)
  })
})
