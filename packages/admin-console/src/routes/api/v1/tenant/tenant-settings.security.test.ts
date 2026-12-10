import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  createFakeDb,
  equalityFilters,
  principal,
} from "#lib/server/route-access.test-fixture.ts"
import * as actualAuth from "#lib/server/auth.ts"

const access = createAccessSimulator()

const tenantRow = (id: string, enabled: boolean) => ({
  id,
  name: id === HOME_TENANT_ID ? "Home" : "Foreign",
  slug: id === HOME_TENANT_ID ? "home" : "foreign",
  enabled,
  pciMode: false,
  consoleIdleTimeoutMinutes: 30,
  consoleAbsoluteTimeoutHours: 8,
  agentIdleTimeoutMinutes: 60,
  agentAbsoluteTimeoutHours: 24,
  defaultPersonaName: "build",
  consoleAssistantPersonaName: null,
  disabledNativeAgents: [],
  defaultAgents: {},
})

const fake = createFakeDb({ tenant: [tenantRow(HOME_TENANT_ID, true), tenantRow(FOREIGN_TENANT_ID, false)] })

type AuditCall = { status: number; options: Record<string, unknown> | undefined }
const audited: AuditCall[] = []

mock.module("#db", () => ({ db: fake.db }))
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, status: number, options?: Record<string, unknown>) => {
    audited.push({ status, options })
  },
}))
mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: { publishConfigChanged: () => undefined },
}))
mock.module("#lib/server/assistant-persona.ts", () => ({
  validateConsoleAssistantPersona: async () => ({ ok: true }),
  hideConsoleAssistantPersona: async () => {},
}))

const { PATCH } = await import("./+server")
const { requiresCsrfCheck } = await import("#lib/server/request-path.ts")

function patch(body: unknown) {
  return PATCH({
    request: new Request("http://localhost/api/v1/tenant", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  } as never)
}

function tenantWrites() {
  return fake.writes.filter((write) => write.op === "update" && write.table === "tenant")
}

async function issuesOf(response: Response): Promise<Array<{ path: string; message: string }>> {
  const body = (await response.json()) as {
    error: { code: string; details?: { issues?: Array<{ path: string; message: string }> } }
  }
  expect(body.error.code).toBe("invalid_request")
  return body.error.details?.issues ?? []
}

beforeEach(() => {
  access.signIn(adminPrincipal())
  fake.writes.length = 0
  audited.length = 0
})

describe("PATCH /api/v1/tenant tenant enabled switch", () => {
  it("answers 401 to a caller without a session and writes nothing", async () => {
    access.signOut()
    expect((await patch({ enabled: false })).status).toBe(401)
    expect(tenantWrites()).toEqual([])
  })

  it("answers 403 to a console member without manage_platform and writes nothing", async () => {
    access.signIn(principal({ flags: { manage_ai: true, manage_departments: true } }))
    expect((await patch({ enabled: false })).status).toBe(403)
    expect(tenantWrites()).toEqual([])
  })

  it("answers 403 to an app token without console access even when its role carries manage_platform", async () => {
    access.signIn(principal({ appOnly: true, flags: { manage_platform: true } }))
    const response = await patch({ enabled: false })
    expect(response.status).toBe(403)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("console_access_required")
    expect(tenantWrites()).toEqual([])
  })

  it("requires the CSRF token for a cookie session", () => {
    expect(requiresCsrfCheck("/api/v1/tenant", "PATCH")).toBe(true)
  })

  it("disabling the tenant saves enabled false and audits a tenant.disable row with the change", async () => {
    const response = await patch({ enabled: false })
    expect(response.status).toBe(200)
    expect(tenantWrites()[0]?.values).toMatchObject({ enabled: false })
    expect(audited).toEqual([
      {
        status: 200,
        options: {
          forceLog: true,
          resource: "tenant",
          resourceId: HOME_TENANT_ID,
          action: "tenant.disable",
          route: undefined,
          details: { change: { v: 1, fields: ["enabled"], masked: [] } },
        },
      },
    ])
  })

  it("re-enabling the tenant audits a tenant.enable row", async () => {
    expect((await patch({ enabled: true, name: "Renamed" })).status).toBe(200)
    expect(tenantWrites()[0]?.values).toMatchObject({ enabled: true, name: "Renamed" })
    expect(audited[0]?.options).toMatchObject({
      action: "tenant.enable",
      details: { change: { v: 1, fields: ["name", "enabled"], masked: [] } },
    })
  })

  it("a change that leaves enabled alone audits a tenant.update row without an enabled change", async () => {
    expect((await patch({ name: "Renamed" })).status).toBe(200)
    expect(audited[0]?.options).toEqual({
      forceLog: true,
      resource: "tenant",
      resourceId: HOME_TENANT_ID,
      action: "tenant.update",
      route: undefined,
      details: { change: { v: 1, fields: ["name"], masked: [] } },
    })
  })

  it("refuses an enabled value that is not a boolean", async () => {
    for (const enabled of ["false", 0, null]) {
      const response = await patch({ enabled })
      expect(response.status).toBe(400)
      expect((await issuesOf(response)).map((issue) => issue.path)).toEqual(["enabled"])
    }
    expect(tenantWrites()).toEqual([])
    expect(audited).toEqual([])
  })

  it("only writes the caller's own tenant (foreign-tenant negative control)", async () => {
    expect((await patch({ enabled: false })).status).toBe(200)
    expect(equalityFilters(tenantWrites()[0]?.condition)).toEqual([{ key: "id", value: HOME_TENANT_ID }])
    fake.writes.length = 0
    const response = await patch({ enabled: false, id: FOREIGN_TENANT_ID })
    expect(response.status).toBe(400)
    expect(tenantWrites()).toEqual([])
  })
})

describe("PATCH /api/v1/tenant body is strict", () => {
  it("refuses an unknown field instead of dropping it, and writes nothing", async () => {
    for (const body of [{ tenantId: FOREIGN_TENANT_ID }, { name: "Home", isDeploymentTenant: false }, { licenseKeyEnc: "x" }]) {
      const response = await patch(body)
      expect(response.status).toBe(400)
      expect(Array.isArray(await issuesOf(response))).toBe(true)
    }
    expect(tenantWrites()).toEqual([])
  })
})

describe("PATCH /api/v1/tenant tenant slug", () => {
  it("refuses a slug change after creation with an issue at slug and writes nothing", async () => {
    for (const slug of ["renamed", "home"]) {
      const response = await patch({ slug })
      expect(response.status).toBe(400)
      expect(await issuesOf(response)).toEqual([{ path: "slug", message: "The slug cannot be changed after creation" }])
    }
    expect(tenantWrites()).toEqual([])
  })
})

describe("PATCH /api/v1/tenant session durations", () => {
  it("refuses a console or agent session duration of 0 hours because sessions always have an absolute timeout", async () => {
    for (const field of ["consoleAbsoluteTimeoutHours", "agentAbsoluteTimeoutHours"]) {
      const response = await patch({ [field]: 0 })
      expect(response.status).toBe(400)
      expect((await issuesOf(response)).map((issue) => issue.path)).toEqual([field])
    }
    expect(tenantWrites()).toEqual([])
  })

  it("saves a session duration of 1 hour or more", async () => {
    expect((await patch({ consoleAbsoluteTimeoutHours: 1, agentAbsoluteTimeoutHours: 168 })).status).toBe(200)
    expect(tenantWrites()[0]?.values).toMatchObject({ consoleAbsoluteTimeoutHours: 1, agentAbsoluteTimeoutHours: 168 })
  })
})
