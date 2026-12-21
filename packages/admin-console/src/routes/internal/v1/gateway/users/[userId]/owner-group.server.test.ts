import { beforeEach, describe, expect, it, mock } from "bun:test"
import { HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"

const OWNER_ID = "b1000000-0000-4000-8000-0000000000d1"
const MEMBER_ID = "b1000000-0000-4000-8000-0000000000d2"
const ADMIN_ROLE = "c1000000-0000-4000-8000-0000000000d1"

type Row = Record<string, unknown>

const tables: Record<string, Row[]> = {}
const fake = createFakeDb(tables)
const quotaRoleIds: Array<readonly string[]> = []

mock.module("#db", () => ({ db: fake.db }))
mock.module("#lib/server/gateway-auth.ts", () => ({ requireGatewayService: () => undefined }))
import * as actualGatewayTenant from "#lib/server/gateway-tenant.ts"
mock.module("#lib/server/gateway-tenant.ts", () => ({
  ...actualGatewayTenant,
  gatewayDeploymentTenantId: async () => HOME_TENANT_ID,
}))
import * as actualLicenseFeatures from "#lib/server/license-features.ts"
mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicenseFeatures,
  getEffectiveLicenseContext: async () => ({}),
  hasLicenseFeature: () => false,
}))
mock.module("#lib/server/secret-fields.ts", () => ({
  readTenantField: async <T>(enc: string | null, _tenantId: string, fallback: T): Promise<T> =>
    enc ? (JSON.parse(enc) as T) : fallback,
}))
import * as actualModelsDev from "#lib/server/models-dev.ts"
mock.module("#lib/server/models-dev.ts", () => ({
  ...actualModelsDev,
  getModelsDevData: async () => ({}),
  findModelInfo: () => null,
}))
mock.module("#lib/server/gateway-user.ts", () => ({
  resolveGatewayUserId: async (_tenantId: string, userId: string) => ({
    id: userId,
    suspendedAt: null,
    idpUserId: `subject-${userId}`,
  }),
}))
mock.module("#lib/server/gateway-quota.ts", () => ({
  evaluateQuota: async (_tenantId: string, _userId: string, roleIds: readonly string[]) => {
    quotaRoleIds.push(roleIds)
    return { allowed: true, remainingTokens: 10 }
  },
}))

const models = await import("./models/+server")
const quota = await import("./quota/checks/+server")

const LOOK_ALIKES = [ReservedGroups.LOCAL_ADMIN_GROUP, "LOCAL_ADMIN_GROUP", " Local_Admin_Group "]

type Handler = (event: { request: Request; params: Record<string, string>; url: URL }) => Promise<Response>

async function modelIds(userId: string, groups: string): Promise<string[]> {
  const url = new URL(`http://localhost/internal/v1/gateway/users/${userId}/models`)
  const response = await (models.GET as unknown as Handler)({
    request: new Request(url, { headers: { "x-user-groups": groups } }),
    params: { userId },
    url,
  })
  expect(response.status).toBe(200)
  const body = (await response.json()) as { data: Array<{ modelId: string }> }
  return body.data.map((model) => model.modelId)
}

async function quotaRolesFor(userId: string, groups: string): Promise<readonly string[]> {
  const url = new URL(`http://localhost/internal/v1/gateway/users/${userId}/quota/checks`)
  const response = await (quota.POST as unknown as Handler)({
    request: new Request(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-user-groups": groups },
      body: JSON.stringify({ modelId: "gpt-5" }),
    }),
    params: { userId },
    url,
  })
  expect(response.status).toBe(200)
  return quotaRoleIds.at(-1) ?? []
}

beforeEach(() => {
  quotaRoleIds.length = 0
  tables.user = [
    { id: OWNER_ID, tenantId: HOME_TENANT_ID, idpUserId: `subject-${OWNER_ID}`, enabled: true, isOwner: true },
    { id: MEMBER_ID, tenantId: HOME_TENANT_ID, idpUserId: `subject-${MEMBER_ID}`, enabled: true, isOwner: false },
  ]
  tables.role = [
    {
      id: ADMIN_ROLE,
      tenantId: HOME_TENANT_ID,
      name: "Global Administrator",
      applicability: "explicit_groups",
      idpGroupIds: [ReservedGroups.LOCAL_ADMIN_GROUP],
      entraGroupIds: [],
      permissions: { ...GLOBAL_ADMINISTRATOR_PERMISSIONS },
    },
  ]
  tables.role_subject_assignment = []
  tables.llm_config = [
    {
      tenantId: HOME_TENANT_ID,
      enabled: true,
      providerId: "openai",
      modelId: "admin-only",
      allowedRoleIds: [ADMIN_ROLE],
      providerConfigEnc: JSON.stringify({ apiKey: "test-key" }),
      modelOptions: {},
    },
  ]
})

describe("gateway models and quota with a forwarded owner group", () => {
  it("does not serve a Global Administrator model to a non-owner whose token names the owner group", async () => {
    for (const group of LOOK_ALIKES) expect(await modelIds(MEMBER_ID, group)).toEqual([])
  })

  it("serves the Global Administrator model to the owner", async () => {
    expect(await modelIds(OWNER_ID, ReservedGroups.LOCAL_ADMIN_GROUP)).toEqual(["admin-only"])
  })

  it("does not give a non-owner the Global Administrator role for quota", async () => {
    for (const group of LOOK_ALIKES) expect(await quotaRolesFor(MEMBER_ID, group)).toEqual([])
  })

  it("keeps the owner's Global Administrator role for quota", async () => {
    expect(await quotaRolesFor(OWNER_ID, ReservedGroups.LOCAL_ADMIN_GROUP)).toEqual([ADMIN_ROLE])
  })
})
