import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  createFakeDb,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualAudit from "#lib/server/audit.ts"

const access = createAccessSimulator()
const fake = createFakeDb({ update_dismissed: [] })

const audited: Array<{ status: number; options: Record<string, unknown> | undefined }> = []

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/audit.ts", () => ({
  ...actualAudit,
  auditLog: async (_auth: unknown, _request: Request, status: number, options?: Record<string, unknown>) => {
    audited.push({ status, options })
  },
}))
mock.module("#db", () => ({ db: fake.db }))

const { POST } = await import("./+server")

function dismiss(body: unknown) {
  return POST(
    routeEvent("http://localhost/api/v1/updates/dismissal", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  )
}

describe("POST /api/v1/updates/dismissal", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    fake.writes.length = 0
    audited.length = 0
  })

  it("requires a CSRF token", () => {
    expect(requiresCsrfCheck("/api/v1/updates/dismissal", "POST")).toBe(true)
  })

  it("answers 401 when unauthenticated", async () => {
    access.signOut()
    expect((await dismiss({ component: "tui", version: "1.2.3" })).status).toBe(401)
  })

  it("answers 400 to an unknown component", async () => {
    expect((await dismiss({ component: "desktop", version: "1.2.3" })).status).toBe(400)
  })

  it("answers 403 to a console member without manage_platform and records nothing", async () => {
    access.signIn(principal({ flags: { manage_ai: true, view_configuration: true } }))
    expect((await dismiss({ component: "tui", version: "1.2.3" })).status).toBe(403)
    expect(fake.writes).toHaveLength(0)
    expect(audited).toHaveLength(0)
  })

  it("answers 403 to an app bearer token without console access even when its role carries manage_platform", async () => {
    access.signIn(principal({ appOnly: true, flags: { manage_platform: true } }))
    const response = await dismiss({ component: "tui", version: "1.2.3" })
    expect(response.status).toBe(403)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("console_access_required")
    expect(fake.writes).toHaveLength(0)
  })

  it("answers 400 to a version that is empty or too long", async () => {
    for (const version of ["", "1".repeat(33)]) {
      expect((await dismiss({ component: "tui", version })).status).toBe(400)
    }
    expect(fake.writes).toHaveLength(0)
  })

  it("takes the snake_case admin_console component and refuses the kebab-case spelling", async () => {
    expect((await dismiss({ component: "admin-console", version: "1.2.3" })).status).toBe(400)
    const response = await dismiss({ component: "admin_console", version: "1.2.3" })
    expect(response.status).toBe(200)
    expect(fake.writes[0]?.values).toMatchObject({ tenantId: HOME_TENANT_ID, component: "admin_console" })
  })

  it("refuses a body that names a tenant", async () => {
    const response = await dismiss({ component: "tui", version: "1.2.3", tenantId: FOREIGN_TENANT_ID })
    expect(response.status).toBe(400)
    expect(fake.writes).toHaveLength(0)
  })

  it("records the dismissal for the caller's tenant and answers in a data envelope", async () => {
    const response = await dismiss({ component: "tui", version: "1.2.3" })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { component: "tui", version: "1.2.3", dismissed: true } })
    expect(fake.writes[0]?.values).toMatchObject({ tenantId: HOME_TENANT_ID, component: "tui" })
  })

  it("lets a role with manage_platform dismiss and audits the dismissal", async () => {
    access.signIn(principal({ flags: { manage_platform: true } }))
    expect((await dismiss({ component: "admin_console", version: "2.0.0" })).status).toBe(200)
    expect(audited).toEqual([
      {
        status: 200,
        options: {
          forceLog: true,
          resource: "update_notice",
          action: "update.dismiss",
          details: {
            component: "admin_console",
            version: "2.0.0",
            change: { v: 1, fields: ["component", "version"], masked: [] },
          },
        },
      },
    ])
  })
})
