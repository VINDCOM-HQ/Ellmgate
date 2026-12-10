import { beforeEach, describe, expect, it, mock } from "bun:test"
import type { SQL } from "drizzle-orm"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { FOREIGN_TENANT_ID, HOME_TENANT_ID, projectRows, rowMatches } from "#lib/server/route-access.test-fixture.ts"

const ACTIVE_ID = "a3000000-0000-4000-8000-000000000001"
const REVOKED_ID = "a3000000-0000-4000-8000-000000000002"
const INTEGRATION_ID = "a3000000-0000-4000-8000-000000000003"
const FOREIGN_ID = "a9000000-0000-4000-8000-000000000009"
const ADMIN_ID = "b1000000-0000-4000-8000-000000000001"
const CSRF_TOKEN = "csrf-token-abc"

type Row = Record<string, unknown>

const seed = (): Row[] => [
  { id: ACTIVE_ID, tenantId: HOME_TENANT_ID, userId: "u1", agentType: "tui", revokedAt: null },
  {
    id: REVOKED_ID,
    tenantId: HOME_TENANT_ID,
    userId: "u2",
    agentType: "desktop",
    revokedAt: new Date("2026-10-01T00:00:00Z"),
  },
  { id: INTEGRATION_ID, tenantId: HOME_TENANT_ID, userId: "u3", agentType: "integration", revokedAt: null },
  { id: FOREIGN_ID, tenantId: FOREIGN_TENANT_ID, userId: "u9", agentType: "tui", revokedAt: null },
]

let rows: Row[] = seed()
const updates: Array<Record<string, unknown>> = []
const audits: Array<{ status: number; action?: string; resourceId?: string; details?: Record<string, unknown> }> = []

type AuthDouble = {
  tenantId: string
  userId: string
  email: string
  roles: string[]
  session: { csrfToken: string } | null
}
let authResult: AuthDouble | Error

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (authResult instanceof Error) throw authResult
    return authResult
  },
  validateCsrf: (request: Request, session: { csrfToken: string }) => {
    if (request.headers.get("x-csrf-token") !== session.csrfToken) throw new ApiError(403, "CSRF validation failed")
  },
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (
    _auth: unknown,
    _request: Request,
    status: number,
    options?: { action?: string; resourceId?: string; details?: Record<string, unknown> },
  ) => {
    audits.push({ status, action: options?.action, resourceId: options?.resourceId, details: options?.details })
  },
}))

mock.module("#db", () => ({
  db: () => ({
    select: (projection?: Record<string, unknown>) => ({
      from: () => ({
        where: (condition: SQL) => ({
          limit: async () =>
            projectRows(
              rows.filter((row) => rowMatches(row, condition)),
              projection,
            ),
        }),
      }),
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: (condition: SQL) => {
          const matched = rows.filter((row) => rowMatches(row, condition))
          updates.push(values)
          rows = rows.map((row) => (matched.includes(row) ? { ...row, ...values } : row))
          const result = matched.map((row) => ({ ...row, ...values }))
          return Object.assign(Promise.resolve(result), { returning: async () => result })
        },
      }),
    }),
  }),
}))

const { POST, DELETE } = await import("./+server")

function call(handler: typeof POST, id: string, options: { csrf?: boolean } = {}) {
  const headers: Record<string, string> = {}
  if (options.csrf !== false) headers["x-csrf-token"] = CSRF_TOKEN
  const method = handler === POST ? "POST" : "DELETE"
  const request = new Request(`https://console.example/api/v1/agents/${id}/revocation`, { method, headers })
  return handler({ request, params: { id }, url: new URL(request.url) } as never)
}

describe("/api/v1/agents/[id]/revocation", () => {
  beforeEach(() => {
    rows = seed()
    updates.length = 0
    audits.length = 0
    authResult = {
      tenantId: HOME_TENANT_ID,
      userId: ADMIN_ID,
      email: "admin@corp.example",
      roles: ["admin"],
      session: { csrfToken: CSRF_TOKEN },
    }
  })

  it("returns 401 when unauthenticated", async () => {
    authResult = new ApiError(401, "Unauthorized")
    expect((await call(POST, ACTIVE_ID)).status).toBe(401)
    expect(updates).toEqual([])
  })

  it("returns 403 for a non-admin", async () => {
    authResult = new ApiError(403, "Insufficient permissions")
    expect((await call(POST, ACTIVE_ID)).status).toBe(403)
    expect((await call(DELETE, REVOKED_ID)).status).toBe(403)
    expect(updates).toEqual([])
  })

  it("rejects a missing CSRF token", async () => {
    expect((await call(POST, ACTIVE_ID, { csrf: false })).status).toBe(403)
    expect(updates).toEqual([])
  })

  it("returns 400 for a non-UUID id", async () => {
    expect((await call(POST, "1 or 1=1")).status).toBe(400)
  })

  it("returns 404 for a foreign-tenant registration", async () => {
    expect((await call(POST, FOREIGN_ID)).status).toBe(404)
    expect(updates).toEqual([])
  })

  it("refuses to revoke an integration registration", async () => {
    const res = await call(POST, INTEGRATION_ID)
    expect(res.status).toBe(403)
    const body = (await res.json()) as { error: { code: string; message: string } }
    expect(body.error.code).toBe("integration_principal_managed")
    expect(body.error.message).not.toBe(body.error.code)
  })

  it("revokes, records the admin and audits before and after", async () => {
    const res = await call(POST, ACTIVE_ID)
    expect(res.status).toBe(200)
    expect(updates[0]).toMatchObject({ revokedBy: ADMIN_ID })
    expect(updates[0]?.revokedAt).toBeInstanceOf(Date)
    expect(audits).toEqual([
      {
        status: 200,
        action: "revoke",
        resourceId: ACTIVE_ID,
        details: {
          userId: "u1",
          agentType: "tui",
          change: { v: 1, fields: ["revokedAt", "revokedBy"], masked: [] },
        },
      },
    ])
  })

  it("is idempotent for an already revoked registration", async () => {
    const res = await call(POST, REVOKED_ID)
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: { revokedAt: string } }).data.revokedAt).toBe("2026-10-01T00:00:00.000Z")
    expect(updates).toEqual([])
  })

  it("restores a revoked registration and audits it", async () => {
    const res = await call(DELETE, REVOKED_ID)
    expect(res.status).toBe(204)
    expect(await res.text()).toBe("")
    expect(updates).toEqual([{ revokedAt: null, revokedBy: null }])
    expect(audits[0]).toMatchObject({ action: "restore", resourceId: REVOKED_ID })
    expect(audits[0]?.details).toEqual({
      userId: "u2",
      agentType: "desktop",
      change: expect.objectContaining({ v: 1, fields: expect.arrayContaining(["revokedAt"]), masked: [] }),
    })
  })

  it("answers 204 when restoring a registration that is not revoked", async () => {
    const res = await call(DELETE, ACTIVE_ID)
    expect(res.status).toBe(204)
    expect(updates).toEqual([])
  })
})
