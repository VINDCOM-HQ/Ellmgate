import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { FOREIGN_TENANT_ID, HOME_TENANT_ID } from "#lib/server/route-access.test-fixture.ts"
import { PRINCIPALS, isCsrfGuarded, sessionEvent } from "#lib/server/session-route-access.test-fixture.ts"
import {
  installSessionExportRouteMocks,
  sessionExportAccess,
} from "#lib/server/session-export/route-security.test-support.ts"
import * as actualService from "#lib/server/session-export/service.ts"

const uploads: Array<{ tenantId: string; userId: string }> = []
const EXPORT_ID = "e1000000-0000-4000-8000-000000000001"
const REPLAYED_KEY = "replayed-key-0001"
const listings: Array<{ tenantId: string; scope: string | null }> = []

installSessionExportRouteMocks()
mock.module("#lib/server/session-export/service.ts", () => ({
  ...actualService,
  uploadExport: async (ctx: { auth: { tenantId: string; userId: string }; request: Request }) => {
    uploads.push({ tenantId: ctx.auth.tenantId, userId: ctx.auth.userId })
    if (ctx.request.headers.get("content-type") !== "application/json") {
      throw new ApiError(415, "Content-Type must be application/json")
    }
    if (ctx.request.headers.get("idempotency-key") === REPLAYED_KEY) {
      return { status: 200 as const, data: { id: EXPORT_ID } }
    }
    return { status: 201 as const, data: { id: EXPORT_ID } }
  },
  listExports: async (ctx: { auth: { tenantId: string }; actor: { isAdmin: boolean } }, scope: string | null) => {
    listings.push({ tenantId: ctx.auth.tenantId, scope })
    if (scope === "all" && !ctx.actor.isAdmin)
      throw new ApiError(403, "Only administrators can list every session export")
    return []
  },
}))

const { GET, POST } = await import("./+server")

const PATH = "/api/v1/session-exports"
const list = (search = "") => GET(sessionEvent(`http://localhost${PATH}${search}`))
const upload = (csrf: boolean | string = true, headers: Record<string, string> = {}) =>
  POST(sessionEvent(`http://localhost${PATH}`, { method: "POST", body: { bundle: {} }, csrf, headers }))

beforeEach(() => {
  uploads.length = 0
  listings.length = 0
  sessionExportAccess.signIn(PRINCIPALS.member)
})

describe("POST /api/v1/session-exports", () => {
  it("answers 401 without a session", async () => {
    sessionExportAccess.signOut()
    expect((await upload()).status).toBe(401)
    expect(uploads).toEqual([])
  })

  it("answers 403 without the CSRF token, before anything is stored", async () => {
    expect(isCsrfGuarded(PATH, "POST")).toBe(true)
    expect((await upload(false)).status).toBe(403)
    expect((await upload("forged-token")).status).toBe(403)
    expect(uploads).toEqual([])
  })

  it("stores the export for the signed-in caller's tenant", async () => {
    expect((await upload()).status).toBe(201)
    expect(uploads).toEqual([{ tenantId: HOME_TENANT_ID, userId: PRINCIPALS.member.userId }])
  })

  it("answers 201 with the Location of the stored export", async () => {
    const response = await upload()
    expect(response.status).toBe(201)
    expect(response.headers.get("location")).toBe(`${PATH}/${EXPORT_ID}`)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ data: { id: EXPORT_ID } })
  })

  it("answers a replay with 200 and the same Location", async () => {
    const response = await upload(true, { "idempotency-key": REPLAYED_KEY })
    expect(response.status).toBe(200)
    expect(response.headers.get("location")).toBe(`${PATH}/${EXPORT_ID}`)
  })
})

describe("GET /api/v1/session-exports access", () => {
  it("answers 403 to a member asking for every export", async () => {
    expect((await list("?scope=all")).status).toBe(403)
  })

  it("lets an administrator list every export of the tenant", async () => {
    sessionExportAccess.signIn(PRINCIPALS.admin)
    expect((await list("?scope=all")).status).toBe(200)
    expect(listings).toEqual([{ tenantId: HOME_TENANT_ID, scope: "all" }])
  })

  it("refuses a foreign tenant id or an unknown query parameter with 400", async () => {
    expect((await list(`?tenantId=${FOREIGN_TENANT_ID}`)).status).toBe(400)
    expect((await list("?owner=someone")).status).toBe(400)
    expect(listings).toEqual([])
  })
})
