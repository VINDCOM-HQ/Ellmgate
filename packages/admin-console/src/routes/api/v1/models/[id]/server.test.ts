import { describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  createFakeDb,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import { describeItemRouteSemantics } from "#lib/server/item-route-semantics.test-support.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualAudit from "#lib/server/audit.ts"
import * as actualPublisher from "#lib/server/config-publisher.ts"
import { License } from "@vindcom/platform-core/schemas/license"

const access = createAccessSimulator()
const HOME_ID = "11111111-0000-4000-8000-000000000001"
const FOREIGN_ID = "99999999-0000-4000-8000-000000000009"
const ENTERPRISE_CONFIGURED_ID = "11111111-0000-4000-8000-000000000002"
const STORED_ENTERPRISE_OPTIONS = { maxOutputTokens: 4096, temperatureDefault: 0.3 }

const fake = createFakeDb({
  llm_config: [
    {
      id: HOME_ID,
      tenantId: HOME_TENANT_ID,
      providerId: "openai",
      modelId: "gpt-test",
      modelType: "chat",
      enabled: true,
      providerConfigEnc: null,
      pricing: null,
      modelOptions: {},
    },
    {
      id: ENTERPRISE_CONFIGURED_ID,
      tenantId: HOME_TENANT_ID,
      providerId: "openai",
      modelId: "gpt-tuned",
      modelType: "chat",
      enabled: true,
      providerConfigEnc: null,
      pricing: null,
      modelOptions: { ...STORED_ENTERPRISE_OPTIONS, reasoning: true },
    },
    { id: FOREIGN_ID, tenantId: FOREIGN_TENANT_ID, name: "foreign" },
  ],
})

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
const audited: Array<{ path: string; status: number }> = []
const auditDetails: Array<Record<string, unknown> | undefined> = []
mock.module("#lib/server/audit.ts", () => ({
  ...actualAudit,
  auditLog: async (
    _auth: unknown,
    request: Request,
    status: number,
    options?: { details?: Record<string, unknown> },
  ) => {
    audited.push({ path: new URL(request.url).pathname, status })
    auditDetails.push(options?.details)
  },
}))
mock.module("#lib/server/config-publisher.ts", () => ({
  ...actualPublisher,
  ConfigPublisher: { ...actualPublisher.ConfigPublisher, publishConfigChanged: () => undefined },
}))
import * as actualLicense from "#lib/server/license-features.ts"
import * as actualSecretFields from "#lib/server/secret-fields.ts"
let licenseFeatures: License.Features = License.DEFAULT_FEATURES.enterprise
mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicense,
  getEffectiveLicenseContext: async () => ({ features: licenseFeatures }),
}))
mock.module("#lib/server/secret-fields.ts", () => ({
  ...actualSecretFields,
  readTenantField: async (encrypted: string | null, _tenantId: string, fallback: unknown) =>
    encrypted ? JSON.parse(encrypted) : fallback,
}))
mock.module("#db", () => ({ db: fake.db }))

const route = await import("./+server")

describeItemRouteSemantics({
  route,
  access,
  homeId: HOME_ID,
  foreignId: FOREIGN_ID,
  collection: "models",
  validPatch: { modelId: "gpt-renamed" },
  invalidPatch: { modelType: "bogus" },
  malformedIds: ["not-a-uuid", "1", "../etc"],
})

describe("PATCH /api/v1/models/[id] partial semantics", () => {
  it("writes only the fields the request names", async () => {
    access.signIn(adminPrincipal())
    fake.writes.length = 0
    const response = await route.PATCH(
      routeEvent(
        `http://localhost/api/v1/models/${HOME_ID}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ modelId: "gpt-2" }),
        },
        { id: HOME_ID },
      ),
    )
    expect(response.status).toBe(200)
    const update = fake.writes.find((write) => write.op === "update")
    expect(update?.values).toEqual({ modelId: "gpt-2" })
  })

  const patchPricing = (pricing: unknown) =>
    route.PATCH(
      routeEvent(
        `http://localhost/api/v1/models/${HOME_ID}`,
        { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ pricing }) },
        { id: HOME_ID },
      ),
    )

  it("stores an override with omitted cache rates omitted, and null clears the override", async () => {
    access.signIn(adminPrincipal())
    fake.writes.length = 0
    expect((await patchPricing({ inputPerMillion: 0, outputPerMillion: 0 })).status).toBe(200)
    expect((await patchPricing(null)).status).toBe(200)
    const updates = fake.writes.filter((write) => write.op === "update").map((write) => write.values)
    expect(updates).toEqual([{ pricing: { inputPerMillion: 0, outputPerMillion: 0 } }, { pricing: null }])
  })
})

describe("PATCH /api/v1/models/[id] input modalities override", () => {
  const patchOptions = (modelOptions: unknown) =>
    route.PATCH(
      routeEvent(
        `http://localhost/api/v1/models/${HOME_ID}`,
        { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ modelOptions }) },
        { id: HOME_ID },
      ),
    )

  it("stores the override and the reasoning flag and audits the change", async () => {
    access.signIn(adminPrincipal())
    fake.writes.length = 0
    audited.length = 0
    auditDetails.length = 0
    const response = await patchOptions({ inputModalities: ["text", "image"], reasoning: false })
    expect(response.status).toBe(200)
    const update = fake.writes.find((write) => write.op === "update")
    expect(update?.values).toEqual({ modelOptions: { inputModalities: ["text", "image"], reasoning: false } })
    expect(audited).toEqual([{ path: `/api/v1/models/${HOME_ID}`, status: 200 }])
    const change = auditDetails[0]?.change as { fields: string[]; masked: string[] } | undefined
    expect(change?.fields.length ?? 0).toBeGreaterThan(0)
    expect(change?.fields.every((field) => field.startsWith("modelOptions"))).toBe(true)
    expect(change?.masked).toEqual([])
    expect(JSON.stringify(auditDetails[0])).not.toContain("inputModalities\":[")
  })

  it.each([[["smell"]], [[]], ["image"], [["text", "text", "image", "pdf", "audio", "video"]]])(
    "refuses the override %j and stores nothing",
    async (inputModalities) => {
      access.signIn(adminPrincipal())
      fake.writes.length = 0
      const response = await patchOptions({ inputModalities })
      expect(response.status).toBe(400)
      expect(fake.writes.filter((write) => write.op === "update")).toEqual([])
    },
  )
})

describe("PATCH /api/v1/models/[id] model options and the edition", () => {
  const patch = (id: string, body: unknown) =>
    route.PATCH(
      routeEvent(
        `http://localhost/api/v1/models/${id}`,
        { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
        { id },
      ),
    )

  const updates = () => fake.writes.filter((write) => write.op === "update").map((write) => write.values)

  const asCaller = (features: License.Features) => {
    access.signIn(adminPrincipal())
    licenseFeatures = features
    fake.writes.length = 0
  }

  it("keeps stored Enterprise options when a Community caller saves the basic options", async () => {
    asCaller(License.DEFAULT_FEATURES.community)
    const response = await patch(ENTERPRISE_CONFIGURED_ID, {
      modelOptions: { reasoning: false, inputModalities: ["text"] },
    })
    expect(response.status).toBe(200)
    expect(updates()).toEqual([
      { modelOptions: { ...STORED_ENTERPRISE_OPTIONS, reasoning: false, inputModalities: ["text"] } },
    ])
  })

  it("keeps stored Enterprise options when a Community caller saves the whole model with basic options", async () => {
    asCaller(License.DEFAULT_FEATURES.community)
    const response = await patch(ENTERPRISE_CONFIGURED_ID, {
      modelId: "gpt-tuned",
      enabled: true,
      providerConfig: {},
      modelOptions: { isSmallModel: true },
    })
    expect(response.status).toBe(200)
    const [values] = updates()
    expect((values as { modelOptions: unknown }).modelOptions).toEqual({
      ...STORED_ENTERPRISE_OPTIONS,
      isSmallModel: true,
    })
  })

  it("still refuses an Enterprise option from a Community caller and writes nothing", async () => {
    asCaller(License.DEFAULT_FEATURES.community)
    const response = await patch(ENTERPRISE_CONFIGURED_ID, { modelOptions: { reasoning: true, maxOutputTokens: 1 } })
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({
      error: { code: "license_required", details: { feature: "customModels" } },
    })
    expect(updates()).toEqual([])
  })

  it("lets a Community caller turn an Enterprise-configured model off without touching its options", async () => {
    asCaller(License.DEFAULT_FEATURES.community)
    const response = await patch(ENTERPRISE_CONFIGURED_ID, { enabled: false })
    expect(response.status).toBe(200)
    expect(updates()).toEqual([{ enabled: false }])
  })

  it("replaces the options as sent for an Enterprise caller, so Enterprise options can be cleared", async () => {
    asCaller(License.DEFAULT_FEATURES.enterprise)
    const response = await patch(ENTERPRISE_CONFIGURED_ID, { modelOptions: { reasoning: true } })
    expect(response.status).toBe(200)
    expect(updates()).toEqual([{ modelOptions: { reasoning: true } }])
  })
})
