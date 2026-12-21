import { beforeEach, describe, expect, mock, test } from "bun:test"
import { useUnlimitedEdition } from "#lib/server/edition-limit.test-support.ts"

useUnlimitedEdition()

const TENANT = "11110000-0000-4000-8000-000000000001"

type Row = Record<string, unknown>

let catalogueRow: Row | null = null
let lookups = 0
let providerConfig: Record<string, unknown> = { apiKey: "k" }

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            lookups += 1
            return catalogueRow ? [catalogueRow] : []
          },
        }),
      }),
    }),
  }),
  withTenantDbTransaction: async () => {
    throw new Error("Tenant transaction was not expected")
  },
}))

mock.module("#lib/server/secret-fields.ts", () => ({
  readTenantField: async () => providerConfig,
}))

mock.module("#lib/server/models-dev.ts", () => ({
  getModelsDevData: async () => ({}),
  findModelInfo: (_data: unknown, providerId: string) =>
    providerId === "anthropic" ? { limit: { context: 200_000, output: 64_000 } } : undefined,
}))

const { resolveAssistantCompactionTarget } = await import("./assistant-compaction-model")

const session = {
  providerId: "openai",
  modelId: "gpt-session",
  providerConfig: { apiKey: "session" },
  contextLimit: 128_000,
  outputLimit: 8_192,
}
const cheap = { providerId: "anthropic", modelId: "claude-haiku-4-5" }
const cheapOption = { providerId: cheap.providerId, modelId: cheap.modelId }

function allowed(...models: Array<{ providerId: string; modelId: string }>) {
  return async () => models.map((model) => ({ ...model, label: model.modelId, contextLimit: 1, outputLimit: 1 }))
}

beforeEach(() => {
  catalogueRow = { providerConfigEnc: null }
  lookups = 0
  providerConfig = { apiKey: "k" }
})

describe("resolveAssistantCompactionTarget", () => {
  test("keeps the session model when the policy names none", async () => {
    const target = await resolveAssistantCompactionTarget({
      tenantId: TENANT,
      policyModel: null,
      session,
      allowedModels: allowed(cheapOption),
    })
    expect(target).toBe(session)
    expect(lookups).toBe(0)
  })

  test("uses the policy model with its own limits when the caller may use it", async () => {
    const target = await resolveAssistantCompactionTarget({
      tenantId: TENANT,
      policyModel: cheap,
      session,
      allowedModels: allowed(cheapOption),
    })
    expect(target).toEqual({
      ...cheapOption,
      providerConfig: { apiKey: "k" },
      contextLimit: 200_000,
      outputLimit: 64_000,
    })
  })

  test("falls back to the session model when the caller may not use the policy model", async () => {
    const target = await resolveAssistantCompactionTarget({
      tenantId: TENANT,
      policyModel: cheap,
      session,
      allowedModels: allowed(),
    })
    expect(target).toBe(session)
    expect(lookups).toBe(0)
  })

  test("falls back when the model is no longer enabled in the catalogue", async () => {
    catalogueRow = null
    const target = await resolveAssistantCompactionTarget({
      tenantId: TENANT,
      policyModel: cheap,
      session,
      allowedModels: allowed(cheapOption),
    })
    expect(target).toBe(session)
  })

  test("falls back when the model's provider has no credentials", async () => {
    providerConfig = {}
    const target = await resolveAssistantCompactionTarget({
      tenantId: TENANT,
      policyModel: cheap,
      session,
      allowedModels: allowed(cheapOption),
    })
    expect(target).toBe(session)
  })
})
