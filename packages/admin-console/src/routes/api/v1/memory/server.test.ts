import { beforeEach, describe, expect, it, mock } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import { MemoryConfig } from "@vindcom/platform-core/schemas/memory-config"
import { useUnlimitedEdition } from "#lib/server/edition-limit.test-support.ts"

useUnlimitedEdition()

import * as __actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({ ...__actualEnv, env: () => ({}) }))

const { llmConfigTable, memoryConfigTable } = await import("#schema")

type AuthMode = "admin" | "member" | "unauthenticated"
type Row = Record<string, unknown>

const TENANT = "11110000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "22220000-0000-4000-8000-000000000002"

let authMode: AuthMode = "admin"
const requiredPermissions: string[] = []
const published: Array<{ tenantId: string; source: string }> = []
const audits: Array<{ status: number; details: Record<string, unknown> | undefined }> = []
const transactionTenants: string[] = []
const memoryRows = new Map<string, Row>()
let catalogue: Array<{ tenantId: string; providerId: string; modelId: string; enabled: boolean }> = []

function fakeTx(tenantId: string) {
  return {
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          limit: async () => {
            if (table === memoryConfigTable) {
              const row = memoryRows.get(tenantId)
              return row ? [row] : []
            }
            if (table === llmConfigTable) {
              return catalogue
                .filter((model) => model.tenantId === tenantId && model.enabled)
                .filter(
                  (model) => model.providerId === lastModelQuery.providerId && model.modelId === lastModelQuery.modelId,
                )
                .map(() => ({ id: "m" }))
            }
            return []
          },
        }),
      }),
    }),
    insert: () => ({
      values: (values: Row) => ({
        onConflictDoUpdate: async () => {
          const existing = memoryRows.get(tenantId) ?? {}
          memoryRows.set(tenantId, { ...existing, ...values, tenantId: values.tenantId })
        },
      }),
    }),
  }
}

let lastModelQuery: MemoryConfig.ModelRef = { providerId: "", modelId: "" }

mock.module("#db", () => ({
  withTenantDbTransaction: async (tenantId: string, run: (tx: unknown) => Promise<unknown>) => {
    transactionTenants.push(tenantId)
    return run(fakeTx(tenantId))
  },
}))

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    if (authMode === "unauthenticated") throw new ApiError(401, "Unauthorized")
    return { tenantId: TENANT, userId: "u" }
  },
  requireRole: async (_request: Request, permission: string) => {
    requiredPermissions.push(permission)
    if (authMode === "unauthenticated") throw new ApiError(401, "Unauthorized")
    if (authMode === "member") throw new ApiError(403, "Forbidden")
    return { tenantId: TENANT, userId: "u" }
  },
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (
    _auth: unknown,
    _request: Request,
    status: number,
    options?: { details?: Record<string, unknown> },
  ) => {
    audits.push({ status, details: options?.details })
  },
}))

mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: {
    publishConfigChanged: async (tenantId: string, source: string) => {
      published.push({ tenantId, source })
    },
  },
}))

const store = await import("#lib/server/memory-config-store.ts")

const { GET, PATCH } = await import("./+server")

function put(body: unknown, raw?: string) {
  if (body && typeof body === "object" && "compactionModel" in body) {
    const model = (body as { compactionModel: MemoryConfig.ModelRef | null }).compactionModel
    if (model && typeof model === "object") lastModelQuery = model
  }
  return PATCH({
    request: new Request("http://localhost/api/v1/memory", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: raw ?? JSON.stringify(body),
    }),
  } as never)
}

function get() {
  return GET({ request: new Request("http://localhost/api/v1/memory") } as never)
}

const DEFAULTS = MemoryConfig.DEFAULTS

beforeEach(() => {
  authMode = "admin"
  requiredPermissions.length = 0
  published.length = 0
  audits.length = 0
  transactionTenants.length = 0
  memoryRows.clear()
  lastModelQuery = { providerId: "", modelId: "" }
  catalogue = [
    { tenantId: TENANT, providerId: "anthropic", modelId: "claude-haiku-4-5", enabled: true },
    { tenantId: TENANT, providerId: "openai", modelId: "gpt-retired", enabled: false },
    { tenantId: FOREIGN_TENANT, providerId: "foreign-provider", modelId: "foreign-model", enabled: true },
  ]
})

describe("GET /api/v1/memory", () => {
  it("refuses a request with no session", async () => {
    authMode = "unauthenticated"
    const response = await get()
    expect(response.status).toBe(401)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(transactionTenants).toEqual([])
  })

  it("refuses a signed-in user who is not an administrator", async () => {
    authMode = "member"
    const response = await get()
    expect(response.status).toBe(403)
    expect(requiredPermissions).toEqual([["manage_ai", "view_configuration"]])
    expect(transactionTenants).toEqual([])
  })

  it("returns the defaults when the tenant has no row", async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ data: DEFAULTS })
    expect(transactionTenants).toEqual([TENANT])
  })

  it("never returns a retired field", async () => {
    const body = (await (await get()).json()) as { data: Record<string, unknown> }
    for (const key of MemoryConfig.RETIRED_KEYS) expect(key in body.data).toBe(false)
  })
})

describe("PATCH /api/v1/memory", () => {
  it("refuses a request with no session without saving or auditing", async () => {
    authMode = "unauthenticated"
    const response = await put({ autoCompaction: false })
    expect(response.status).toBe(401)
    expect(transactionTenants).toEqual([])
    expect(published).toEqual([])
    expect(audits).toEqual([])
  })

  it("refuses a signed-in user who is not an administrator", async () => {
    authMode = "member"
    const response = await put({ autoCompaction: false })
    expect(response.status).toBe(403)
    expect(requiredPermissions).toEqual(["manage_ai"])
    expect(transactionTenants).toEqual([])
    expect(published).toEqual([])
    expect(audits).toEqual([])
  })

  it.each([
    ["a threshold below 50", { compactionThresholdPercent: 49 }],
    ["a threshold above 95", { compactionThresholdPercent: 96 }],
    ["a fractional threshold", { compactionThresholdPercent: 80.5 }],
    ["a string threshold", { compactionThresholdPercent: "80" }],
    ["a zero local retention", { localSessionRetentionDays: 0 }],
    ["a local retention above ten years", { localSessionRetentionDays: 3651 }],
    ["a negative gateway retention", { gatewaySessionRetentionDays: -1 }],
    ["a model without an id", { compactionModel: { providerId: "anthropic" } }],
    ["a model with an empty provider", { compactionModel: { providerId: " ", modelId: "x" } }],
    ["a model with extra keys", { compactionModel: { providerId: "a", modelId: "b", tenantId: FOREIGN_TENANT } }],
    ["a non-boolean switch", { autoCompaction: "yes" }],
  ])("rejects %s with 400 and saves nothing", async (_label, body) => {
    const response = await put(body)
    expect(response.status).toBe(400)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(memoryRows.size).toBe(0)
    expect(published).toEqual([])
    expect(audits).toEqual([])
  })

  it("rejects a body that is not JSON", async () => {
    const response = await put(undefined, "{not json")
    expect(response.status).toBe(400)
    expect(memoryRows.size).toBe(0)
  })

  it.each([
    ["a model that is not in the catalogue", { providerId: "anthropic", modelId: "made-up" }],
    ["a disabled model", { providerId: "openai", modelId: "gpt-retired" }],
    ["a model that only exists in a foreign tenant", { providerId: "foreign-provider", modelId: "foreign-model" }],
  ])("rejects %s as the compaction model with 400", async (_label, compactionModel) => {
    const response = await put({ compactionModel })
    expect(response.status).toBe(400)
    expect(
      ((await response.json()) as { error: { details: { issues: Array<{ message: string }> } } }).error.details
        .issues[0]?.message,
    ).toBe(store.COMPACTION_MODEL_UNAVAILABLE_MESSAGE)
    expect(transactionTenants).toEqual([TENANT])
    expect(memoryRows.size).toBe(0)
    expect(published).toEqual([])
    expect(audits).toEqual([])
  })

  it("saves the new settings for the caller's own tenant, publishes and returns the saved row", async () => {
    const response = await put({
      autoCompaction: false,
      compactionThresholdPercent: 70,
      compactionModel: { providerId: "anthropic", modelId: "claude-haiku-4-5" },
      localSessionRetentionDays: 30,
      gatewaySessionRetentionDays: 90,
      confirmGatewayRetention: true,
    })
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({
      data: {
        ...DEFAULTS,
        autoCompaction: false,
        compactionThresholdPercent: 70,
        compactionModel: { providerId: "anthropic", modelId: "claude-haiku-4-5" },
        localSessionRetentionDays: 30,
        gatewaySessionRetentionDays: 90,
      },
    })
    expect(memoryRows.get(TENANT)).toMatchObject({
      compactionModelProvider: "anthropic",
      compactionModelId: "claude-haiku-4-5",
    })
    expect(published).toEqual([{ tenantId: TENANT, source: "memory" }])
  })

  it("takes the tenant from the session, never from the body", async () => {
    const response = await put({ autoCompaction: false, tenantId: FOREIGN_TENANT })
    expect(response.status).toBe(200)
    expect(transactionTenants).toEqual([TENANT])
    expect(memoryRows.has(FOREIGN_TENANT)).toBe(false)
    expect(memoryRows.get(TENANT)?.tenantId).toBe(TENANT)
  })

  it("ignores a retired field sent by an old page", async () => {
    const response = await put({ customSystemPrompt: "old", instructionFilePolicy: "deny", outputPruning: false })
    expect(response.status).toBe(200)
    const body = (await response.json()) as { data: Record<string, unknown> }
    expect(body.data.outputPruning).toBe(false)
    expect("customSystemPrompt" in body.data).toBe(false)
    expect(memoryRows.get(TENANT)).not.toHaveProperty("customSystemPrompt")
  })

  it("clears the compaction model and the threshold with null", async () => {
    await put({
      compactionModel: { providerId: "anthropic", modelId: "claude-haiku-4-5" },
      compactionThresholdPercent: 60,
    })
    const response = await put({ compactionModel: null, compactionThresholdPercent: null })
    const body = (await response.json()) as { data: MemoryConfig.Settings }
    expect(body.data.compactionModel).toBeNull()
    expect(body.data.compactionThresholdPercent).toBeNull()
    expect(memoryRows.get(TENANT)).toMatchObject({ compactionModelProvider: null, compactionModelId: null })
  })

  it("audits which settings changed without their values", async () => {
    const response = await put({ outputPruning: false, gatewaySessionRetentionDays: 14, confirmGatewayRetention: true })
    expect(response.status).toBe(200)
    expect(audits).toEqual([
      {
        status: 200,
        details: {
          section: "memory",
          gatewayRetentionConfirmed: true,
          change: { v: 1, fields: ["outputPruning", "gatewaySessionRetentionDays"], masked: [] },
        },
      },
    ])
  })

  it("saves another setting while the stored compaction model is no longer enabled", async () => {
    memoryRows.set(TENANT, {
      ...store.settingsToColumns({ ...DEFAULTS, compactionModel: { providerId: "openai", modelId: "gpt-retired" } }),
      tenantId: TENANT,
    })
    const response = await put({
      autoCompaction: false,
      compactionModel: { providerId: "openai", modelId: "gpt-retired" },
    })
    expect(response.status).toBe(200)
    const body = (await response.json()) as { data: MemoryConfig.Settings }
    expect(body.data.autoCompaction).toBe(false)
    expect(body.data.compactionModel).toEqual({ providerId: "openai", modelId: "gpt-retired" })
  })

  it("still rejects switching to a different disabled model", async () => {
    memoryRows.set(TENANT, {
      ...store.settingsToColumns({
        ...DEFAULTS,
        compactionModel: { providerId: "anthropic", modelId: "claude-haiku-4-5" },
      }),
      tenantId: TENANT,
    })
    const response = await put({ compactionModel: { providerId: "openai", modelId: "gpt-retired" } })
    expect(response.status).toBe(400)
    expect(
      ((await response.json()) as { error: { details: { issues: Array<{ message: string }> } } }).error.details
        .issues[0]?.message,
    ).toBe(store.COMPACTION_MODEL_UNAVAILABLE_MESSAGE)
  })
})

describe("PATCH /api/v1/memory web app conversation deletion", () => {
  it.each([
    ["turning deletion on", null, 30],
    ["shortening deletion", 90, 30],
  ])("refuses %s without confirmation and saves nothing", async (_label, stored, requested) => {
    memoryRows.set(TENANT, {
      ...store.settingsToColumns({ ...DEFAULTS, gatewaySessionRetentionDays: stored }),
      tenantId: TENANT,
    })
    const response = await put({ gatewaySessionRetentionDays: requested })
    expect(response.status).toBe(409)
    expect(((await response.json()) as { error: { message: string } }).error.message).toBe(
      store.GATEWAY_RETENTION_CONFIRMATION_MESSAGE,
    )
    expect(memoryRows.get(TENANT)?.gatewaySessionRetentionDays).toBe(stored)
    expect(published).toEqual([])
    expect(audits).toEqual([])
  })

  it("accepts turning deletion on once confirmed and audits the confirmation", async () => {
    const response = await put({ gatewaySessionRetentionDays: 30, confirmGatewayRetention: true })
    expect(response.status).toBe(200)
    expect(memoryRows.get(TENANT)?.gatewaySessionRetentionDays).toBe(30)
    expect(audits[0]?.details).toMatchObject({
      gatewayRetentionConfirmed: true,
      change: { v: 1, fields: ["gatewaySessionRetentionDays"] },
    })
  })

  it.each([
    ["lengthening deletion", 30, 90],
    ["turning deletion off", 30, null],
    ["keeping the same period", 30, 30],
  ])("does not ask for confirmation when %s", async (_label, stored, requested) => {
    memoryRows.set(TENANT, {
      ...store.settingsToColumns({ ...DEFAULTS, gatewaySessionRetentionDays: stored }),
      tenantId: TENANT,
    })
    const response = await put({ gatewaySessionRetentionDays: requested })
    expect(response.status).toBe(200)
  })

  it("does not ask for confirmation for other settings while deletion is already on", async () => {
    memoryRows.set(TENANT, {
      ...store.settingsToColumns({ ...DEFAULTS, gatewaySessionRetentionDays: 30 }),
      tenantId: TENANT,
    })
    expect((await put({ outputPruning: false })).status).toBe(200)
  })

  it("rejects a confirmation flag that is not exactly true", async () => {
    const response = await put({ gatewaySessionRetentionDays: 30, confirmGatewayRetention: "yes" })
    expect(response.status).toBe(400)
    expect(memoryRows.size).toBe(0)
  })
})

describe("/api/v1/memory CSRF guard", () => {
  it("requires a CSRF token for PATCH", () => {
    expect(requiresCsrfCheck("/api/v1/memory", "PATCH")).toBe(true)
  })
})
