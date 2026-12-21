import { beforeEach, describe, expect, it, mock } from "bun:test"
import { HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"
import * as actualLicense from "#lib/server/license-features.ts"

const licence = { licensed: true, tier: "community" }
const persona = (n: number, name: string) => ({
  id: `22222222-0000-4000-8000-00000000000${n}`,
  tenantId: HOME_TENANT_ID,
  name,
  description: null,
  mode: "primary",
  color: null,
  prompt: "Help.",
  enabled: true,
  hidden: false,
  model: null,
  modelStrategy: "inherit",
  routingRules: [],
  permission: {},
  createdAt: new Date(`2026-01-0${n}T00:00:00Z`),
})
const tables: Record<string, Record<string, unknown>[]> = {
  agent_persona: [persona(1, "build"), persona(2, "alpha"), persona(3, "beta"), persona(4, "gamma")],
  tenant: [{ id: HOME_TENANT_ID, defaultPersonaName: "gamma", consoleAssistantPersonaName: null, defaultAgents: {} }],
}
const fake = createFakeDb(tables)

mock.module("#db", () => ({ db: fake.db }))
mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicense,
  getEffectiveLicenseContext: async () => ({ ...licence }),
}))
mock.module("#lib/server/gateway-auth.ts", () => ({ requireGatewayService: () => {} }))
mock.module("#lib/server/gateway-tenant.ts", () => ({ gatewayDeploymentTenantId: async () => HOME_TENANT_ID }))
mock.module("#lib/server/assistant-persona.ts", () => ({
  getConsoleAssistantExcludeNames: async () => new Set<string>(),
  assertPersonaNotConsoleAssistant: async () => {},
}))

const collection = await import("./+server")
const single = await import("./[personaId]/+server")

type Persona = { name: string; enabled: boolean }

async function listed(query = ""): Promise<Persona[]> {
  const url = new URL(`http://localhost/internal/v1/gateway/personas${query}`)
  const response = await collection.GET({ request: new Request(url), url } as never)
  return ((await response.json()) as { data: Persona[] }).data
}

async function byId(id: string): Promise<Persona> {
  const url = new URL(`http://localhost/internal/v1/gateway/personas/${id}`)
  const response = await single.GET({ request: new Request(url), url, params: { personaId: id } } as never)
  return ((await response.json()) as { data: Persona }).data
}

beforeEach(() => {
  licence.tier = "community"
})

describe("gateway personas under the Community limit", () => {
  it("reports the newest unpinned custom persona as disabled and keeps the pinned default", async () => {
    const enabled = Object.fromEntries((await listed()).map((entry) => [entry.name, entry.enabled]))
    expect(enabled).toEqual({ alpha: true, beta: false, build: true, gamma: true })
    expect((await listed("?selectable=true")).map((entry) => entry.name)).toEqual(["alpha", "build", "gamma"])
    expect((await byId(persona(3, "beta").id)).enabled).toBe(false)
    expect(fake.writes).toEqual([])
  })

  it("restores every persona as soon as Enterprise is active", async () => {
    licence.tier = "enterprise"
    expect((await listed()).every((entry) => entry.enabled)).toBe(true)
    expect((await byId(persona(3, "beta").id)).enabled).toBe(true)
  })
})
