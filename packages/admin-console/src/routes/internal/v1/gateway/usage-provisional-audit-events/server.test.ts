import { beforeEach, describe, expect, it, mock } from "bun:test"
import { auditTrailTable, tenantTable } from "#schema"
import { describeIngestIdempotency, freshIdempotencyKey } from "../../../../../../test/helpers/ingest-idempotency"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()

const TOKEN = "gateway-service-token-0123456789"
let configuredToken: string | undefined = TOKEN

mock.module("#runtime-env", () => ({
  env: () => ({ GATEWAY_TO_CONSOLE_TOKEN: configuredToken }),
}))

const DEPLOYMENT = "db000000-0000-4000-8000-000000000001"
const TENANT = "a1111111-1111-4111-8111-111111111111"
const USER = "b2222222-2222-4222-8222-222222222222"
const ENTRY = "c3333333-3333-4333-8333-333333333333"

type TenantRow = { id: string; idpDirectoryId: string; entraDirectoryId: string }
let tenantRows: TenantRow[] = []
const inserted: Array<Record<string, unknown>> = []

function selectFrom(table: unknown) {
  return {
    where: () => ({
      limit: async () => (table === tenantTable ? tenantRows : []),
    }),
  }
}

const client = {
  select: () => ({ from: selectFrom }),
  insert: () => ({
    values: async (values: Record<string, unknown>) => {
      inserted.push(values)
    },
  }),
}

mock.module("#db", () => ({
  db: () => client,
  withTenantDbTransaction: async (_tenantId: string, run: (tx: typeof client) => Promise<unknown>) => run(client),
}))

const { POST } = await import("./+server")
const Receipts = await import("#lib/server/audit-ingest-receipt.ts")
Receipts.useAuditReceiptStore(Receipts.createMemoryAuditReceiptStore())
const { SYSTEM_AUDIT_ACTOR_ID } = await import("#lib/server/audit-constants.ts")

const baseEvent = {
  entryId: ENTRY,
  userId: USER,
  action: "gateway.usage_provisional.dead_lettered",
  initiatedBy: "system",
  attempts: 12,
  entryState: "open",
  createdAt: "2026-10-17T03:00:00.123456789Z",
}

function post(body: unknown, authorization = `Bearer ${TOKEN}`, key: string | null = freshIdempotencyKey()) {
  return POST({
    request: new Request("http://localhost/internal/v1/gateway/usage-provisional-audit-events", {
      method: "POST",
      headers: {
        authorization,
        "content-type": "application/json",
        ...(key === null ? {} : { "idempotency-key": key }),
      },
      body: JSON.stringify(body),
    }),
  } as never)
}

beforeEach(() => {
  configuredToken = TOKEN
  tenantRows = [{ id: DEPLOYMENT, idpDirectoryId: TENANT, entraDirectoryId: TENANT }]
  inserted.length = 0
})

describe("POST /internal/v1/gateway/usage-provisional-audit-events", () => {
  it("records a dead-lettered usage entry as a system action against the deployment tenant", async () => {
    const response = await post(baseEvent)
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ data: { accepted: 1 } })
    expect(inserted).toEqual([
      {
        tenantId: DEPLOYMENT,
        actorId: SYSTEM_AUDIT_ACTOR_ID,
        actorEmail: null,
        action: "gateway.usage_provisional.dead_lettered",
        resource: "gateway_usage_provisional",
        resourceId: ENTRY,
        signature: expect.any(String),
        signedAt: expect.any(String),
        ipAddress: "system",
        details: {
          initiatedBy: "system",
          userId: USER,
          attempts: 12,
          entryState: "open",
          createdAt: baseEvent.createdAt,
        },
      },
    ])
  })

  it("records one audit row when the gateway retries the same dead letter with the same key", async () => {
    const key = freshIdempotencyKey()
    const first = await post(baseEvent, `Bearer ${TOKEN}`, key)
    const second = await post(baseEvent, `Bearer ${TOKEN}`, key)
    expect(first.status).toBe(202)
    expect(second.status).toBe(200)
    expect(await second.json()).toEqual({ data: { accepted: 1 } })
    expect(inserted).toHaveLength(1)
  })

  it("accepts a finalised entry whose settlement never succeeded", async () => {
    const response = await post({ ...baseEvent, entryState: "finalized" })
    expect(response.status).toBe(202)
    expect(inserted).toHaveLength(1)
  })

  it("answers 503 through the real tenant resolver when no deployment tenant is configured", async () => {
    tenantRows = []
    const response = await post(baseEvent)
    expect(response.status).toBe(503)
    expect(inserted).toEqual([])
  })

  it.each([
    ["the deployment tenant id", DEPLOYMENT],
    ["a foreign tenant id", "e5555555-5555-4555-8555-555555555555"],
    ["an IdP directory id", TENANT],
  ])("rejects a body tenant_id carrying %s with 400", async (_label, tenantId) => {
    const response = await post({ ...baseEvent, tenant_id: tenantId })
    expect(response.status).toBe(400)
    expect(inserted).toEqual([])
  })

  it("answers 503 when the gateway service token is not configured", async () => {
    configuredToken = undefined
    const response = await post(baseEvent)
    expect(response.status).toBe(503)
    expect(inserted).toEqual([])
  })

  it.each([
    ["no credentials", ""],
    ["a token of a different length", "Bearer short"],
    ["a token of the same length", `Bearer ${"x".repeat(TOKEN.length)}`],
  ])("refuses %s with 401", async (_label, authorization) => {
    const response = await post(baseEvent, authorization)
    expect(response.status).toBe(401)
    expect(inserted).toEqual([])
  })

  it.each([
    ["another action", { action: "gateway.session_retention.purge" }],
    ["a user initiator", { initiatedBy: "user" }],
    ["a non-uuid entry", { entryId: "not-a-uuid" }],
    ["a non-uuid user", { userId: "not-a-uuid" }],
    ["a negative attempt count", { attempts: -1 }],
    ["an unbounded attempt count", { attempts: 1_000_001 }],
    ["a closed entry state", { entryState: "swept" }],
    ["a creation time that is not a timestamp", { createdAt: "yesterday" }],
    ["an unexpected field", { payload: "sealed" }],
  ])("rejects %s with 400 and records nothing", async (_label, override) => {
    const response = await post({ ...baseEvent, ...override })
    expect(response.status).toBe(400)
    expect(inserted).toEqual([])
  })
})

describeIngestIdempotency(
  "POST /internal/v1/gateway/usage-provisional-audit-events",
  (key) => post(baseEvent, `Bearer ${TOKEN}`, key),
  (key) => post({ ...baseEvent, attempts: 13 }, `Bearer ${TOKEN}`, key),
  () => inserted.length,
)
