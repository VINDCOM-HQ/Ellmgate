import { beforeEach, describe, expect, it, mock } from "bun:test"
import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { ApiError } from "#lib/server/api-utils.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import * as actualPersona from "#lib/server/assistant-persona.ts"
import * as actualLicense from "#lib/server/license-features.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"
const PERSONA = "console-assistant"

type Resolution =
  | { ready: true; personaName: string; providerId: string; modelId: string }
  | { ready: false; reason: "no_permission" }

const READY: Resolution = { ready: true, personaName: PERSONA, providerId: "openai", modelId: "gpt-test" }

const state = {
  authenticated: true,
  licensed: true,
  gatewayReady: true,
  gatewayChecks: [] as string[],
  personaName: PERSONA as string | null,
  resolution: READY as Resolution,
}

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    if (!state.authenticated) throw new ApiError(401, "Unauthorized")
    return { tenantId: TENANT, userId: "subject-1", email: "user@example.test", roles: [], session: { id: "auth-1" } }
  },
}))
mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicense,
  getEffectiveLicenseContext: async () => ({ licensed: state.licensed }),
  hasLicenseFeature: (license: { licensed: boolean }) => license.licensed,
}))
mock.module("#lib/server/department-auth.ts", () => ({ getMergedPermissionFlags: async () => ({ admin: false }) }))
mock.module("#lib/server/assistant-persona.ts", () => ({
  ...actualPersona,
  getConsoleAssistantPersonaName: async () => state.personaName,
  resolveConsoleAssistant: async () => state.resolution,
  resolveMatchedRoleIds: async () => [],
}))
mock.module("#lib/server/assistant-models.ts", () => ({
  listConsoleAssistantModels: async () => ({
    modelStrategy: "fixed",
    models: [
      { providerId: "openai", modelId: "gpt-test", label: "GPT test", contextLimit: 128_000, outputLimit: 8_192 },
    ],
  }),
}))
mock.module("#lib/server/console-gateway-assertion.ts", () => ({
  consoleAssistantGatewayReady: async (tenantId: string) => {
    state.gatewayChecks.push(tenantId)
    return state.gatewayReady
  },
}))
mock.module("#lib/server/assistant-memory-config.ts", () => ({
  loadAssistantContextPolicy: async () => ({ autoCompaction: true, compactionThresholdPercent: 80 }),
}))

const routeModule = await import("./+server")
const { GET } = routeModule

const PATH = "/api/v1/assistant/status"

async function status(): Promise<{ response: Response; data: AssistantApi.Status; raw: string }> {
  const response = await GET({ request: new Request(`http://localhost${PATH}`) } as never)
  const raw = await response.text()
  const parsed = response.ok ? AssistantApi.Status.parse((JSON.parse(raw) as { data: unknown }).data) : null
  return { response, data: parsed as AssistantApi.Status, raw }
}

beforeEach(() => {
  state.authenticated = true
  state.licensed = true
  state.gatewayReady = true
  state.gatewayChecks = []
  state.personaName = PERSONA
  state.resolution = READY
})

describe("GET /api/v1/assistant/status", () => {
  it("exports only GET and is a read outside the CSRF check", () => {
    expect(Object.keys(routeModule).sort()).toEqual(["GET"])
    expect(requiresCsrfCheck(PATH, "GET")).toBe(false)
  })

  it("refuses unauthenticated callers with 401", async () => {
    state.authenticated = false
    expect((await status()).response.status).toBe(401)
  })

  it("reports license_required without the console assistant licence", async () => {
    state.licensed = false
    const { response, data } = await status()
    expect(response.status).toBe(200)
    expect(data).toMatchObject({ ready: false, licensed: false, reason: "license_required", personaName: null })
    expect(data).not.toHaveProperty("message")
  })

  it("reports not_configured when no persona is assigned", async () => {
    state.personaName = null
    expect((await status()).data).toMatchObject({ ready: false, reason: "not_configured", personaName: null })
  })

  it("reports a blocked caller with the resolution reason", async () => {
    state.resolution = { ready: false, reason: "no_permission" }
    const blocked = (await status()).data
    expect(blocked).toEqual({ ready: false, licensed: true, reason: "no_permission", personaName: PERSONA })
  })

  it("returns the ready status in camelCase with no-store caching", async () => {
    const { response, data, raw } = await status()
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(data).toMatchObject({
      ready: true,
      personaName: PERSONA,
      providerId: "openai",
      modelId: "gpt-test",
      modelStrategy: "fixed",
      compaction: { autoEnabled: true },
    })
    expect(raw).not.toContain("providerID")
  })

  it("reports misconfigured when the gateway service credential or the assertion signing key is missing", async () => {
    state.gatewayReady = false
    const { response, data } = await status()
    expect(response.status).toBe(200)
    expect(data).toEqual({ ready: false, licensed: true, reason: "misconfigured", personaName: PERSONA })
    expect(state.gatewayChecks).toEqual([TENANT])
  })

  it("does not ask about gateway credentials before a persona is assigned", async () => {
    state.personaName = null
    state.gatewayReady = false
    expect((await status()).data).toMatchObject({ reason: "not_configured" })
    expect(state.gatewayChecks).toEqual([])
  })
})
