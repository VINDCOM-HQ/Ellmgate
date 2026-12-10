import { beforeEach, describe, expect, it, mock } from "bun:test"
import { adminPrincipal, createAccessSimulator, principal, routeEvent } from "#lib/server/route-access.test-fixture.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualAudit from "#lib/server/audit.ts"
import * as actualModelsDev from "#lib/server/models-dev.ts"

const PATH = "/api/v1/model-catalog/refreshes"

const access = createAccessSimulator()
const refreshes: number[] = []
const failures = { next: false }
const audits: Array<{ status: number; options: Record<string, unknown> | undefined }> = []

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/audit.ts", () => ({
  ...actualAudit,
  auditLog: async (_auth: unknown, _request: Request, status: number, options?: Record<string, unknown>) => {
    audits.push({ status, options })
  },
}))
mock.module("#lib/server/models-dev.ts", () => ({
  ...actualModelsDev,
  refreshModelsDevCatalog: async () => {
    if (failures.next) throw new Error("models.dev unreachable")
    refreshes.push(Date.now())
  },
}))

const { POST } = await import("./+server")

const refresh = () =>
  POST(
    routeEvent(`http://localhost${PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }),
  )

beforeEach(() => {
  refreshes.length = 0
  audits.length = 0
  failures.next = false
  access.signIn(adminPrincipal())
})

describe(PATH, () => {
  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await refresh()).status).toBe(401)
    expect(refreshes).toHaveLength(0)
  })

  it("answers 403 to a member who asks for a refresh", async () => {
    access.signIn(principal())
    expect((await refresh()).status).toBe(403)
    expect(refreshes).toHaveLength(0)
  })

  it("requires a CSRF token", () => {
    expect(requiresCsrfCheck(PATH, "POST")).toBe(true)
  })

  it("refreshes the shared catalogue and reports when", async () => {
    const response = await refresh()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(response.headers.get("location")).toBeNull()
    const body = await response.json()
    expect(Object.keys(body.data)).toEqual(["refreshedAt"])
    expect(Number.isNaN(Date.parse(body.data.refreshedAt))).toBe(false)
    expect(refreshes).toHaveLength(1)
    expect(audits).toEqual([
      {
        status: 200,
        options: expect.objectContaining({
          resource: "model_catalog",
          action: "catalog.refresh",
          forceLog: true,
          details: { change: { v: 1, fields: [], masked: [] } },
        }),
      },
    ])
  })

  it("answers a house error when the refresh fails", async () => {
    failures.next = true
    const response = await refresh()
    expect(response.status).toBeGreaterThanOrEqual(500)
    expect((await response.json()).error.code).toBeString()
  })
})
