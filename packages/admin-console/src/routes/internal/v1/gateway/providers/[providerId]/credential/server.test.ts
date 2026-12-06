import { beforeEach, describe, expect, mock, test } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()

const TENANT = "11110000-0000-4000-8000-000000000001"
const API_KEY = "sk-provider-do-not-audit-0123456789"

const state: { authorised: boolean; audits: Array<Record<string, unknown>> } = { authorised: true, audits: [] }

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: () => {
    if (!state.authorised) throw new ApiError(401, "Unauthorized")
  },
}))
mock.module("#lib/server/gateway-tenant.ts", () => ({ gatewayDeploymentTenantId: async () => TENANT }))
mock.module("#lib/server/gateway/provider-credential.ts", () => ({
  resolveTenantProviderCredential: async (_tenantId: string, providerId: string) =>
    providerId === "openai"
      ? { providerConfigured: true, credential: { apiKey: API_KEY, baseUrl: null, apiVersion: null } }
      : { providerConfigured: false, credential: null },
}))
mock.module("#db", () => ({
  db: () => ({
    insert: () => ({
      values: async (row: Record<string, unknown>) => {
        state.audits.push(row)
      },
    }),
  }),
}))

const { GET } = await import("./+server")

async function call(providerId: string) {
  const request = new Request(`https://console.example.internal/internal/v1/gateway/providers/${providerId}/credential`)
  return (await GET({ request, params: { providerId } } as never)) as Response
}

beforeEach(() => {
  state.authorised = true
  state.audits = []
})

describe("GET /internal/v1/gateway/providers/{providerId}/credential", () => {
  test("audits the credential read against the system actor with the gateway as subject, never the tenant id", async () => {
    expect((await call("openai")).status).toBe(200)
    expect(state.audits).toHaveLength(1)
    expect(state.audits[0]).toMatchObject({
      tenantId: TENANT,
      actorId: "00000000-0000-0000-0000-000000000000",
      action: "gateway.credential.access",
      details: { providerId: "openai", subject: "gateway-service" },
    })
    expect(JSON.stringify(state.audits)).not.toContain(API_KEY)
  })

  test("refuses a caller without the gateway service credential and audits nothing", async () => {
    state.authorised = false
    expect((await call("openai")).status).toBe(401)
    expect(state.audits).toEqual([])
  })

  test("answers 404 for a provider with no shared credential and audits nothing", async () => {
    expect((await call("anthropic")).status).toBe(404)
    expect(state.audits).toEqual([])
  })
})
