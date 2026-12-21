import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  createFakeDb,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualDepartmentAuth from "#lib/server/department-auth.ts"
import * as actualLicense from "#lib/server/license-features.ts"
import { ApiError } from "@vindcom/platform-core/http/api-error"

const access = createAccessSimulator()
const licence = { licensed: true, tier: "community" }
let held: readonly string[] = ["manage_security", "manage_ai", "view_configuration"]
const row = (prefix: string, n: number, extra: Record<string, unknown> = {}) => ({
  id: `${prefix}000000-0000-4000-8000-00000000000${n}`,
  tenantId: HOME_TENANT_ID,
  createdAt: new Date(`2026-01-0${n}T00:00:00Z`),
  ...extra,
})
const fake = createFakeDb({
  llm_config: [row("11", 1), row("11", 2), row("11", 3), row("11", 4)],
  agent_persona: [row("22", 1, { name: "build" }), row("22", 2, { name: "alpha" })],
  policy: [row("33", 1)],
  tenant: [{ id: HOME_TENANT_ID, defaultPersonaName: null, consoleAssistantPersonaName: null, defaultAgents: {} }],
})

mock.module("#db", () => ({ db: fake.db }))
const asked: string[][] = []
mock.module("#lib/server/auth.ts", () => ({ ...actualAuth, requireAuth: access.requireAuth }))
mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  requireAnyPermission: async (request: Request, permissions: readonly string[]) => {
    const auth = await access.requireAuth(request)
    asked.push([...permissions])
    if (!permissions.some((permission) => held.includes(permission))) throw new ApiError(403, "Forbidden", "forbidden")
    return auth
  },
}))
mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicense,
  getEffectiveLicenseContext: async () => ({ ...licence }),
}))

const { GET } = await import("./+server")

const read = (resource: string) =>
  GET(routeEvent(`http://localhost/api/v1/edition-limits?resource=${resource}`, { method: "GET" }))

beforeEach(() => {
  licence.tier = "community"
  held = ["manage_security", "manage_ai", "view_configuration"]
  asked.length = 0
  access.signIn(adminPrincipal())
})

describe("GET /api/v1/edition-limits", () => {
  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await read("models")).status).toBe(401)
  })

  it("answers 403 to a member without a configuration permission, before reading the query", async () => {
    access.signIn(principal())
    held = []
    expect((await read("models")).status).toBe(403)
    expect((await read("sandbox")).status).toBe(403)
  })

  it("answers 400 to a missing or unknown resource", async () => {
    expect((await read("sandbox")).status).toBe(400)
    expect((await GET(routeEvent("http://localhost/api/v1/edition-limits", { method: "GET" }))).status).toBe(400)
  })

  it("needs an AI configuration permission for models and personas", async () => {
    held = ["manage_security"]
    expect((await read("policies")).status).toBe(200)
    expect((await read("models")).status).toBe(403)
    expect((await read("customPersonas")).status).toBe(403)
    held = ["view_configuration"]
    expect((await read("models")).status).toBe(200)
  })

  it("reports Community usage, the limit and the paused models, uncached", async () => {
    const response = await read("models")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(((await response.json()) as { data: unknown }).data).toEqual({
      edition: "community",
      resource: "models",
      limit: 3,
      count: 4,
      pausedIds: [row("11", 4).id],
    })
  })

  it("counts only custom personas", async () => {
    const body = (await (await read("customPersonas")).json()) as { data: { count: number; limit: number } }
    expect(body.data).toMatchObject({ count: 1, limit: 2 })
  })

  it("reports no limit in Enterprise", async () => {
    licence.tier = "enterprise"
    const body = (await (await read("policies")).json()) as { data: { limit: null; pausedIds: string[] } }
    expect(body.data).toMatchObject({ edition: "enterprise", limit: null, pausedIds: [] })
  })
})
