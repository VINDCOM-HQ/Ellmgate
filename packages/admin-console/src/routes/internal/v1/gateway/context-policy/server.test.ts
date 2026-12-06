import { beforeEach, describe, expect, mock, test } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { MemoryConfig } from "@vindcom/platform-core/schemas/memory-config"

const SERVICE_TOKEN = "gateway-service-token-0123456789abcdef"
const TENANT = "11110000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "0badf00d-0000-4000-8000-000000000099"

type Row = Record<string, unknown>

let storedRows = new Map<string, Row>()
let serviceToken: string | undefined = SERVICE_TOKEN
const transactionTenants: string[] = []
let tenantResolveCalls = 0
let deploymentConfigured = true

mock.module("#db", () => ({
  withTenantDbTransaction: async (tenantId: string, run: (tx: unknown) => Promise<unknown>) => {
    transactionTenants.push(tenantId)
    const row = storedRows.get(tenantId)
    return run({
      select: () => ({
        from: () => ({ where: () => ({ limit: async () => (row ? [row] : []) }) }),
      }),
    })
  },
}))

mock.module("#runtime-env", () => ({
  env: () => ({ GATEWAY_TO_CONSOLE_TOKEN: serviceToken }),
}))

mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: async () => {
    tenantResolveCalls += 1
    if (!deploymentConfigured) throw new ApiError(503, "Deployment tenant is not configured")
    return TENANT
  },
}))

const { GET } = await import("./+server")

type GetEvent = Parameters<typeof GET>[0]

function callGet(authorization?: string): Promise<Response> {
  const headers = authorization ? { authorization } : undefined
  const request = new Request(`http://admin.test/internal/v1/gateway/context-policy`, { headers })
  return Promise.resolve(GET({ request, params: {} } as unknown as GetEvent))
}

const authorised = `Bearer ${SERVICE_TOKEN}`

function row(overrides: Row = {}): Row {
  return {
    autoCompaction: true,
    outputPruning: true,
    compactionThresholdPercent: null,
    compactionModelProvider: null,
    compactionModelId: null,
    localSessionRetentionDays: null,
    gatewaySessionRetentionDays: null,
    personalisationEnabled: true,
    maxMemoriesPerUser: 100,
    memoryRetentionDays: null,
    autoExtractMemories: true,
    ...overrides,
  }
}

beforeEach(() => {
  storedRows = new Map()
  serviceToken = SERVICE_TOKEN
  transactionTenants.length = 0
  tenantResolveCalls = 0
  deploymentConfigured = true
})

describe("GET /internal/v1/gateway/context-policy", () => {
  test("rejects a request without the gateway service token", async () => {
    const response = await callGet()
    expect(response.status).toBe(401)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(tenantResolveCalls).toBe(0)
    expect(transactionTenants).toEqual([])
  })

  test("rejects a request with the wrong service token", async () => {
    const response = await callGet("Bearer not-the-token")
    expect(response.status).toBe(401)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(transactionTenants).toEqual([])
  })

  test("fails closed with 503 when no service token is configured", async () => {
    serviceToken = undefined
    const response = await callGet(authorised)
    expect(response.status).toBe(503)
    expect(transactionTenants).toEqual([])
  })

  test("fails closed with 503 before a deployment tenant is configured, without reading any policy", async () => {
    deploymentConfigured = false
    storedRows.set(TENANT, row({ autoCompaction: false }))
    const response = await callGet(authorised)
    expect(response.status).toBe(503)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(transactionTenants).toEqual([])
    expect(await response.text()).not.toContain("autoCompaction")
  })

  test("reads only the deployment tenant's row, never a foreign tenant's", async () => {
    storedRows.set(FOREIGN_TENANT, row({ autoCompaction: false }))
    const body = (await (await callGet(authorised)).json()) as { data: Record<string, unknown> }
    expect(body.data.autoCompaction).toBe(true)
    expect(transactionTenants).toEqual([TENANT])
  })

  test("returns today's behaviour as defaults when the tenant has no row", async () => {
    const response = await callGet(authorised)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({
      data: {
        autoCompaction: true,
        compactionThresholdPercent: null,
        compactionModel: null,
        gatewaySessionRetentionDays: null,
      },
    })
    expect(tenantResolveCalls).toBe(1)
    expect(transactionTenants).toEqual([TENANT])
  })

  test("returns only the gateway fields of the resolved tenant's row", async () => {
    storedRows.set(
      TENANT,
      row({
        autoCompaction: false,
        compactionThresholdPercent: 75,
        compactionModelProvider: "anthropic",
        compactionModelId: "claude-haiku-4-5",
        localSessionRetentionDays: 7,
        gatewaySessionRetentionDays: 180,
      }),
    )
    const response = await callGet(authorised)
    const body = (await response.json()) as { data: Record<string, unknown> }
    expect(body.data).toEqual({
      autoCompaction: false,
      compactionThresholdPercent: 75,
      compactionModel: { providerId: "anthropic", modelId: "claude-haiku-4-5" },
      gatewaySessionRetentionDays: 180,
    })
    expect(MemoryConfig.ContextPolicy.strict().safeParse(body.data).success).toBe(true)
    expect(transactionTenants).toEqual([TENANT])
  })

  test("drops a stored value outside the allowed range rather than passing it on", async () => {
    storedRows.set(TENANT, row({ compactionThresholdPercent: 10, gatewaySessionRetentionDays: 0 }))
    const body = (await (await callGet(authorised)).json()) as { data: Record<string, unknown> }
    expect(body.data.compactionThresholdPercent).toBeNull()
    expect(body.data.gatewaySessionRetentionDays).toBeNull()
  })

  test("returns no model when only half of the model pair is stored", async () => {
    storedRows.set(TENANT, row({ compactionModelProvider: "anthropic", compactionModelId: null }))
    const body = (await (await callGet(authorised)).json()) as { data: Record<string, unknown> }
    expect(body.data.compactionModel).toBeNull()
  })
})
