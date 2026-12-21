import { beforeEach, describe, expect, it, mock } from "bun:test"
import { HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"
import * as actualLicense from "#lib/server/license-features.ts"

const licence = { licensed: true, tier: "community", features: {} }
const model = (n: number, enabled = true) => ({
  id: `11111111-0000-4000-8000-00000000000${n}`,
  tenantId: HOME_TENANT_ID,
  providerId: "openai",
  modelId: `model-${n}`,
  enabled,
  allowedRoleIds: [],
  modelOptions: {},
  createdAt: new Date(`2026-01-0${n}T00:00:00Z`),
})
const tables: Record<string, Record<string, unknown>[]> = { llm_config: [] }
const fake = createFakeDb(tables)

mock.module("#db", () => ({ db: fake.db }))
mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicense,
  getEffectiveLicenseContext: async () => ({ ...licence }),
  hasLicenseFeature: () => false,
}))
mock.module("#lib/server/gateway-auth.ts", () => ({ requireGatewayService: () => {} }))
mock.module("#lib/server/gateway-tenant.ts", () => ({ gatewayDeploymentTenantId: async () => HOME_TENANT_ID }))
mock.module("#lib/server/gateway-roles.ts", () => ({
  parseGroupsHeader: () => [],
  parseActingRoleIdsHeader: () => [],
  parsePrincipalHeader: (id: string) => id,
  resolveEffectiveRoleIds: async () => [],
  withActingPersonRoles: async () => [[]],
}))
mock.module("#lib/server/models-dev.ts", () => ({
  getModelsDevData: async () => ({}),
  findModelInfo: () => null,
}))

const { GET } = await import("./+server")

async function servedModelIds(): Promise<string[]> {
  const url = new URL("http://localhost/internal/v1/gateway/users/u1/models")
  const response = await GET({ request: new Request(url), params: { userId: "u1" }, url } as never)
  const body = (await response.json()) as { data: Array<{ modelId: string }> }
  return body.data.map((entry) => entry.modelId)
}

beforeEach(() => {
  licence.licensed = true
  licence.tier = "community"
  tables.llm_config = [model(5), model(4), model(3), model(2, false), model(1)]
})

describe("gateway model list under the Community limit", () => {
  it("serves only the oldest three configured models, counting disabled ones", async () => {
    expect((await servedModelIds()).sort()).toEqual(["model-1", "model-3"])
  })

  it("never rewrites the stored enabled flag", async () => {
    await servedModelIds()
    expect(fake.writes).toEqual([])
    expect(tables.llm_config?.map((row) => row.enabled)).toEqual([true, true, true, false, true])
  })

  it("serves every enabled model again as soon as Enterprise is active", async () => {
    licence.tier = "enterprise"
    expect((await servedModelIds()).sort()).toEqual(["model-1", "model-3", "model-4", "model-5"])
  })
})
