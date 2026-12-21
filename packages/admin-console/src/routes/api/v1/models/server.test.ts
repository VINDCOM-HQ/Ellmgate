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
import * as actualPublisher from "#lib/server/config-publisher.ts"
import * as actualLicense from "#lib/server/license-features.ts"
import * as actualModelsGuard from "#lib/server/license-models-guard.ts"
import * as actualSecretFields from "#lib/server/secret-fields.ts"
import * as actualModelsDev from "#lib/server/models-dev.ts"

const PATH = "/api/v1/models"

const access = createAccessSimulator()
const fake = createFakeDb({
  llm_config: [
    {
      id: "11111111-0000-4000-8000-000000000001",
      tenantId: HOME_TENANT_ID,
      providerId: "openai",
      modelId: "home-model",
      providerConfigEnc: JSON.stringify({ apiKey: "sk-home-secret-value" }),
      pricing: null,
    },
    {
      id: "11111111-0000-4000-8000-000000000002",
      tenantId: HOME_TENANT_ID,
      providerId: "openai",
      modelId: "home-model",
      providerConfigEnc: null,
      pricing: { inputPerMillion: 1, outputPerMillion: 2 },
    },
    {
      id: "11111111-0000-4000-8000-000000000003",
      tenantId: HOME_TENANT_ID,
      providerId: "openai",
      modelId: "home-unpriced",
      providerConfigEnc: null,
      pricing: null,
    },
    {
      id: "99999999-0000-4000-8000-000000000009",
      tenantId: FOREIGN_TENANT_ID,
      providerId: "openai",
      modelId: "foreign-model",
      providerConfigEnc: null,
    },
  ],
})

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/audit.ts", () => ({ ...actualAudit, auditLog: async () => undefined }))
mock.module("#lib/server/config-publisher.ts", () => ({
  ...actualPublisher,
  ConfigPublisher: { ...actualPublisher.ConfigPublisher, publishConfigChanged: () => undefined },
}))
mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicense,
  getEffectiveLicenseContext: async () => ({ licensed: true, tier: "enterprise" }),
}))
mock.module("#lib/server/license-models-guard.ts", () => ({
  ...actualModelsGuard,
  assertModelWriteAllowed: async () => undefined,
}))
mock.module("#lib/server/secret-fields.ts", () => ({
  ...actualSecretFields,
  encryptTenantField: async (value: unknown) => JSON.stringify(value),
  readTenantField: async (encrypted: string | null, _tenantId: string, fallback: unknown) =>
    encrypted ? JSON.parse(encrypted) : fallback,
}))
mock.module("#db", () => ({ db: fake.db }))
mock.module("#lib/server/models-dev.ts", () => ({
  ...actualModelsDev,
  readModelsDevCatalog: async () => ({
    openai: {
      id: "openai",
      name: "OpenAI",
      models: { "home-model": { id: "home-model", name: "Home", cost: { input: 2, output: 8, cache_read: 0.5 } } },
    },
  }),
}))

const { GET, POST } = await import("./+server")

const list = () => GET(routeEvent(`http://localhost${PATH}`, { method: "GET" }))
const create = (body: unknown) =>
  POST(
    routeEvent(`http://localhost${PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  )

const validModel = { providerId: "openai", modelId: "gpt-test" }

beforeEach(() => {
  fake.writes.length = 0
  access.signIn(adminPrincipal())
})

describe("/api/v1/models", () => {
  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await list()).status).toBe(401)
    expect((await create(validModel)).status).toBe(401)
    expect(fake.writes).toEqual([])
  })

  it("answers 403 to a member who tries to create a model", async () => {
    access.signIn(principal())
    expect((await create(validModel)).status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("requires a CSRF token for POST", () => {
    expect(requiresCsrfCheck(PATH, "POST")).toBe(true)
  })

  it("lists only the caller's tenant and masks provider secrets", async () => {
    access.signIn(principal())
    const response = await list()
    expect(response.status).toBe(200)
    const text = await response.text()
    expect(text).not.toContain("sk-home-secret-value")
    expect(text).not.toContain("foreign-model")
    const body = JSON.parse(text) as { data: Array<{ modelId: string }> }
    expect(body.data.map((row) => row.modelId)).toEqual(["home-model", "home-model", "home-unpriced"])
  })

  it("lists the effective pricing with its source and keeps pricing as the stored override", async () => {
    const body = (await (await list()).json()) as {
      data: Array<{ id: string; pricing: unknown; effectivePricing: { source: string; rates: unknown } }>
    }
    const byId = new Map(body.data.map((row) => [row.id.slice(-1), row]))
    expect(byId.get("1")?.pricing).toBeNull()
    expect(byId.get("1")?.effectivePricing).toEqual({
      source: "models_dev",
      rates: { inputPerMillion: 2, outputPerMillion: 8, cacheReadPerMillion: 0.5, cacheWritePerMillion: 2 },
    })
    expect(byId.get("2")?.pricing).toEqual({ inputPerMillion: 1, outputPerMillion: 2 })
    expect(byId.get("2")?.effectivePricing).toEqual({
      source: "admin_override",
      rates: { inputPerMillion: 1, outputPerMillion: 2, cacheReadPerMillion: 0.5, cacheWritePerMillion: 1 },
    })
    expect(byId.get("3")?.effectivePricing).toEqual({ source: "none", rates: null })
  })

  it("stores omitted cache rates as omitted, never as zero", async () => {
    expect((await create({ ...validModel, pricing: { inputPerMillion: 3, outputPerMillion: 15 } })).status).toBe(201)
    const insert = fake.writes.find((write) => write.op === "insert")
    expect((insert?.values as { pricing: unknown }).pricing).toEqual({ inputPerMillion: 3, outputPerMillion: 15 })
  })

  it("refuses a body that names a tenant, and creates the model in the caller's tenant", async () => {
    expect((await create({ ...validModel, tenantId: FOREIGN_TENANT_ID })).status).toBe(400)
    expect(fake.writes).toEqual([])
    expect((await create(validModel)).status).toBe(201)
    const insert = fake.writes.find((write) => write.op === "insert")
    expect((insert?.values as { tenantId: string }).tenantId).toBe(HOME_TENANT_ID)
  })

  it("answers 400 to an invalid body", async () => {
    for (const body of [
      {},
      { ...validModel, providerId: "" },
      { ...validModel, modelId: "x".repeat(256) },
      { ...validModel, allowedRoleIds: ["not-a-uuid"] },
      { ...validModel, pricing: { inputPerMillion: -1, outputPerMillion: 1 } },
      { ...validModel, providerConfig: { apiKey: "sk-test", baseUrl: "https://example.com" } },
      { ...validModel, providerConfig: { authType: "oauth" } },
      { ...validModel, modelOptions: { temperature: 1 } },
      {
        ...validModel,
        modelOptions: { googleSafetySettings: [{ category: "HARM_CATEGORY_HARASSMENT", threshold: "OFF", x: 1 }] },
      },
      { ...validModel, pricing: { inputPerMillion: 1, outputPerMillion: 1, currency: "AUD" } },
    ]) {
      expect((await create(body)).status).toBe(400)
    }
    expect(fake.writes).toEqual([])
  })
})
