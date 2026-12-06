import { beforeEach, describe, expect, it, mock } from "bun:test"
import * as actualEnv from "#runtime-env"
import * as actualAssistantPersona from "#lib/server/assistant-persona.ts"
import * as actualProviderCredential from "#lib/server/gateway/provider-credential.ts"
import { FOREIGN_TENANT_ID, HOME_TENANT_ID } from "#lib/server/route-access.test-fixture.ts"
import { installConsoleRouteMocks } from "../../../../../../test/helpers/console-route-mocks"
import { ROUTES_ROOT, loadHandlers, sweepEvent, sweptRoute } from "../../../../../../test/helpers/route-sweep"

const SERVICE_TOKEN = "gateway-to-console-token-for-item-reads"
const HOME_PERSONA = "f1000000-0000-4000-8000-000000000001"
const FOREIGN_PERSONA = "f9000000-0000-4000-8000-000000000009"
const credentialLookups: Array<{ tenantId: string; providerId: string }> = []

mock.module("#runtime-env", () => ({ ...actualEnv, env: () => ({ GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN }) }))

installConsoleRouteMocks({
  tenant: [
    { id: HOME_TENANT_ID, isDeploymentTenant: true },
    { id: FOREIGN_TENANT_ID, isDeploymentTenant: false },
  ],
  agent_persona: [
    {
      id: HOME_PERSONA,
      tenantId: HOME_TENANT_ID,
      name: "builder",
      prompt: "Build.",
      enabled: true,
      hidden: false,
      model: null,
      permission: {},
    },
    {
      id: FOREIGN_PERSONA,
      tenantId: FOREIGN_TENANT_ID,
      name: "outsider",
      prompt: "Leak.",
      enabled: true,
      hidden: false,
    },
  ],
})

mock.module("#lib/server/assistant-persona.ts", () => ({
  ...actualAssistantPersona,
  assertPersonaNotConsoleAssistant: async () => undefined,
}))
mock.module("#lib/server/gateway/provider-credential.ts", () => ({
  ...actualProviderCredential,
  resolveTenantProviderCredential: async (tenantId: string, providerId: string) => {
    credentialLookups.push({ tenantId, providerId })
    return { providerConfigured: tenantId === HOME_TENANT_ID && providerId === "home-provider", credential: null }
  },
}))

async function read(path: string, params: Record<string, string>): Promise<Response> {
  const route = sweptRoute(`${ROUTES_ROOT}/internal/v1/gateway/${path}/+server.ts`)
  const handler = (await loadHandlers(route)).find(([method]) => method === "GET")?.[1]
  if (!handler) throw new Error(`GET ${path} has no handler`)
  return handler(sweepEvent(route, "GET", { params, headers: { authorization: `Bearer ${SERVICE_TOKEN}` } }))
}

beforeEach(() => {
  credentialLookups.length = 0
})

describe("gateway persona reads stay inside the deployment tenant", () => {
  it("serves a persona of the deployment tenant by id", async () => {
    expect((await read("personas/[personaId]", { personaId: HOME_PERSONA })).status).toBe(200)
  })

  it("answers 404 for a persona of a foreign tenant by id", async () => {
    expect((await read("personas/[personaId]", { personaId: FOREIGN_PERSONA })).status).toBe(404)
  })

  it.each([["not-a-uuid"], [`${HOME_PERSONA}0`], [""]])("answers 400 to the persona id %j", async (personaId) => {
    expect((await read("personas/[personaId]", { personaId })).status).toBe(400)
  })
})

describe("gateway provider credential reads stay inside the deployment tenant", () => {
  it("looks the provider up in the deployment tenant only", async () => {
    expect((await read("providers/[providerId]/credential", { providerId: "home-provider" })).status).toBe(404)
    expect(credentialLookups).toEqual([{ tenantId: HOME_TENANT_ID, providerId: "home-provider" }])
  })

  it("answers 404 for a provider the deployment tenant has not configured", async () => {
    expect((await read("providers/[providerId]/credential", { providerId: "foreign-provider" })).status).toBe(404)
  })

  it("answers 400 to a provider id longer than 128 characters before any lookup", async () => {
    expect((await read("providers/[providerId]/credential", { providerId: "p".repeat(129) })).status).toBe(400)
    expect(credentialLookups).toEqual([])
  })
})
