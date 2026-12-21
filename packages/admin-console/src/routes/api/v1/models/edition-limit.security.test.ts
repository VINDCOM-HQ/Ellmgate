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
import * as actualAuth from "#lib/server/auth.ts"
import * as actualAudit from "#lib/server/audit.ts"
import * as actualPublisher from "#lib/server/config-publisher.ts"
import * as actualLicense from "#lib/server/license-features.ts"
import * as actualModelsGuard from "#lib/server/license-models-guard.ts"
import * as actualSecretFields from "#lib/server/secret-fields.ts"

const PATH = "/api/v1/models"
const licence = { licensed: true, tier: "community" }
const modelRow = (n: number, tenantId = HOME_TENANT_ID) => ({
  id: `11111111-0000-4000-8000-00000000000${n}`,
  tenantId,
  providerId: "openai",
  modelId: `model-${n}`,
  enabled: true,
  providerConfigEnc: null,
  createdAt: new Date(`2026-01-0${n}T00:00:00Z`),
})
const tables: Record<string, Record<string, unknown>[]> = { llm_config: [] }
const fake = createFakeDb(tables)
const access = createAccessSimulator()

mock.module("#db", () => ({ db: fake.db }))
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
  getEffectiveLicenseContext: async () => ({ ...licence }),
}))
mock.module("#lib/server/license-models-guard.ts", () => ({
  ...actualModelsGuard,
  assertModelWriteAllowed: async () => undefined,
}))
mock.module("#lib/server/secret-fields.ts", () => ({
  ...actualSecretFields,
  encryptTenantField: async (value: unknown) => JSON.stringify(value),
  readTenantField: async (_encrypted: string | null, _tenantId: string, fallback: unknown) => fallback,
}))

const { POST } = await import("./+server")

const create = (body: unknown) =>
  POST(
    routeEvent(`http://localhost${PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  )
const inserts = () => fake.writes.filter((write) => write.op === "insert" && write.table === "llm_config")
const validModel = { providerId: "openai", modelId: "gpt-new" }

beforeEach(() => {
  fake.writes.length = 0
  licence.licensed = true
  licence.tier = "community"
  tables.llm_config = [modelRow(1), modelRow(2), modelRow(9, FOREIGN_TENANT_ID)]
  access.signIn(adminPrincipal())
})

describe("Community model limit on POST /api/v1/models", () => {
  it("answers 401 without a session and 403 to a member, before counting anything", async () => {
    access.signOut()
    expect((await create(validModel)).status).toBe(401)
    access.signIn(principal())
    expect((await create(validModel)).status).toBe(403)
    expect(fake.writes).toEqual([])
  })

  it("validates the body before the limit", async () => {
    tables.llm_config = [modelRow(1), modelRow(2), modelRow(3)]
    expect((await create({ providerId: "" })).status).toBe(400)
    expect(fake.writes).toEqual([])
  })

  it("creates the third model and ignores another tenant's rows", async () => {
    expect((await create(validModel)).status).toBe(201)
    expect(inserts()).toHaveLength(1)
  })

  it("refuses the fourth model with the licence refusal", async () => {
    tables.llm_config = [modelRow(1), modelRow(2), modelRow(3)]
    const response = await create(validModel)
    expect(response.status).toBe(403)
    const body = (await response.json()) as { error: { code: string; message: string; details: unknown } }
    expect(body.error.code).toBe("license_required")
    expect(body.error.message).toBe(
      "Community Edition allows up to 3 models. Remove one, or activate Enterprise to add more.",
    )
    expect(body.error.details).toEqual({ requirement: "edition_limit", resource: "models", limit: 3 })
    expect(inserts()).toEqual([])
  })

  it("refuses a new model while already over the limit, counting disabled models too", async () => {
    tables.llm_config = [1, 2, 3, 4].map((n) => ({ ...modelRow(n), enabled: n % 2 === 0 }))
    expect((await create(validModel)).status).toBe(403)
    expect(inserts()).toEqual([])
  })

  it("never limits Enterprise", async () => {
    licence.tier = "enterprise"
    tables.llm_config = [1, 2, 3, 4, 5, 6].map((n) => modelRow(n))
    expect((await create(validModel)).status).toBe(201)
  })

  it("limits again once the Enterprise licence lapses", async () => {
    licence.tier = "enterprise"
    licence.licensed = false
    tables.llm_config = [modelRow(1), modelRow(2), modelRow(3)]
    expect((await create(validModel)).status).toBe(403)
  })
})
