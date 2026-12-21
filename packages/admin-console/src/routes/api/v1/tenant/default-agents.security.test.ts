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

const access = createAccessSimulator()

const tenantRow = (id: string) => ({
  id,
  name: id === HOME_TENANT_ID ? "Home" : "Foreign",
  slug: id,
  pciMode: false,
  consoleIdleTimeoutMinutes: 30,
  defaultPersonaName: "build",
  consoleAssistantPersonaName: null,
  disabledNativeAgents: [],
  defaultAgents: id === HOME_TENANT_ID ? {} : { desktop: "foreign-reviewer" },
})

const personaRow = (tenantId: string, name: string, mode: string, enabled = true) => ({
  id: crypto.randomUUID(),
  tenantId,
  name,
  mode,
  enabled,
})

const fake = createFakeDb({
  tenant: [tenantRow(HOME_TENANT_ID), tenantRow(FOREIGN_TENANT_ID)],
  agent_persona: [
    personaRow(HOME_TENANT_ID, "reviewer", "primary"),
    personaRow(HOME_TENANT_ID, "helper", "subagent"),
    personaRow(HOME_TENANT_ID, "retired", "primary", false),
    personaRow(FOREIGN_TENANT_ID, "foreign-reviewer", "primary"),
  ],
})

const audited: number[] = []
const published: string[] = []

mock.module("#db", () => ({ db: fake.db }))
import * as actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, status: number) => {
    audited.push(status)
  },
}))
mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: {
    publishConfigChanged: (tenantId: string) => {
      published.push(tenantId)
    },
  },
}))
mock.module("#lib/server/assistant-persona.ts", () => ({
  validateConsoleAssistantPersona: async () => ({ ok: true }),
  hideConsoleAssistantPersona: async () => {},
}))

const { GET, PATCH } = await import("./+server")
const { requiresCsrfCheck } = await import("#lib/server/request-path.ts")

function put(body: unknown) {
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

describe("PATCH /api/v1/tenant default agent per app", () => {
  beforeEach(() => {
    access.signIn(adminPrincipal())
    fake.writes.length = 0
    audited.length = 0
    published.length = 0
  })

  it("returns 401 when unauthenticated and writes nothing", async () => {
    access.signOut()
    expect((await put({ defaultAgents: { desktop: "reviewer" } })).status).toBe(401)
    expect(tenantWrites()).toEqual([])
  })

  it("returns 403 for a signed-in member without the admin role", async () => {
    access.signIn(principal())
    expect((await put({ defaultAgents: { desktop: "reviewer" } })).status).toBe(403)
    expect(tenantWrites()).toEqual([])
  })

  it("requires the CSRF token for a cookie session", () => {
    expect(requiresCsrfCheck("/api/v1/tenant", "PATCH")).toBe(true)
  })

  it("stores the per-app default, audits it and republishes the config", async () => {
    const response = await put({ defaultAgents: { desktop: "reviewer", tui: "plan" } })
    expect(response.status).toBe(200)
    const [write] = tenantWrites()
    expect(write?.values).toMatchObject({ defaultAgents: { desktop: "reviewer", tui: "plan" } })
    expect(audited).toEqual([200])
    expect(published).toEqual([HOME_TENANT_ID])
  })

  it("clears one app back to the organisation default with null", async () => {
    expect((await put({ defaultAgents: { tui: null } })).status).toBe(200)
    expect(tenantWrites()[0]?.values).toMatchObject({ defaultAgents: {} })
  })

  it("only writes the caller's own tenant and cannot name another tenant's persona (IDOR)", async () => {
    const response = await put({ defaultAgents: { desktop: "foreign-reviewer" } })
    expect(response.status).toBe(400)
    expect(tenantWrites()).toEqual([])
    expect((await put({ defaultAgents: { desktop: "reviewer" }, id: FOREIGN_TENANT_ID })).status).toBe(400)
    expect(tenantWrites()).toEqual([])
    expect((await put({ defaultAgents: { desktop: "reviewer" } })).status).toBe(200)
    expect(equalityFilters(tenantWrites()[0]?.condition)).toEqual([{ key: "id", value: HOME_TENANT_ID }])
  })

  it("refuses a sub-agent, a disabled persona, an unknown app or a malformed name", async () => {
    for (const body of [
      { defaultAgents: { desktop: "helper" } },
      { defaultAgents: { desktop: "retired" } },
      { defaultAgents: { desktop: "ghost" } },
      { defaultAgents: { mainframe: "reviewer" } },
      { defaultAgents: { desktop: "../etc" } },
      { defaultAgents: { desktop: "Reviewer\r\n" } },
      { defaultAgents: ["reviewer"] },
    ]) {
      expect((await put(body)).status).toBe(400)
    }
    expect(tenantWrites()).toEqual([])
  })

  it("refuses to switch off a built-in agent that is still an app's default", async () => {
    expect((await put({ disabledNativeAgents: ["build"] })).status).toBe(400)
    expect((await put({ disabledNativeAgents: ["title"] })).status).toBe(400)
    expect(tenantWrites()).toEqual([])
    expect((await put({ disabledNativeAgents: ["explore", "plan"] })).status).toBe(200)
  })

  it("keeps a switch-off of the former console seeds, which are engine built-ins", async () => {
    const formerSeeds = ["orchestrator", "security-review", "code-review", "test-writer", "documentation"]
    expect((await put({ disabledNativeAgents: ["explore", ...formerSeeds] })).status).toBe(200)
    expect(tenantWrites().at(-1)?.values).toMatchObject({ disabledNativeAgents: ["explore", ...formerSeeds] })
    expect((await put({ disabledNativeAgents: ["spec-writer"] })).status).toBe(400)
  })

  it("refuses a built-in default that the same request switches off", async () => {
    expect((await put({ defaultAgents: { tui: "plan" }, disabledNativeAgents: ["plan"] })).status).toBe(400)
  })

  it("GET returns the caller's per-app defaults only", async () => {
    const body = (await (await GET({ request: new Request("http://localhost/api/v1/tenant") } as never)).json()) as {
      data: { id: string; defaultAgents: unknown }
    }
    expect(body.data.id).toBe(HOME_TENANT_ID)
    expect(body.data.defaultAgents).toEqual({})
  })
})
