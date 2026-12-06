import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import postgres from "postgres"

const TEST_URL = process.env.USAGE_MIGRATION_TEST_DATABASE_URL?.trim()
const TENANT = randomUUID()
const USER = randomUUID()
const SECOND_USER = randomUUID()
const DEPARTMENT = randomUUID()
const KEY = randomUUID()
const RUN = TENANT.slice(0, 8)

type CatalogRow = { id: string; data: postgres.JSONValue; fetched_at: Date }
let catalogSnapshot: CatalogRow[] = []

describe.skipIf(!TEST_URL)("ordinary quota on throwaway PostgreSQL", () => {
  let sql: postgres.Sql
  let reserve: typeof import("./token-limit-reservation").reserveTokenLimit
  let settle: typeof import("./token-limit-reservation").settleTokenLimit
  let record: typeof import("./usage-ledger").recordUsageEntry
  let reserveIntegration: typeof import("./gateway-budget-reservation").reserveGatewayBudget

  beforeAll(async () => {
    const url = new URL(TEST_URL!)
    if (
      !url.pathname.includes("test") ||
      !["127.0.0.1", "localhost"].includes(url.hostname) ||
      process.env.DATABASE_URL !== TEST_URL
    )
      throw new Error("Throwaway local database required")
    sql = postgres(TEST_URL!, { max: 2, onnotice: () => {} })
    await sql`INSERT INTO tenant(id, name, slug, entra_directory_id, idp_directory_id, audit_signing_key_enc) VALUES (${TENANT}, 'Quota', ${`quota-test-${RUN}`}, ${TENANT}, ${TENANT}, ${await testAuditSigningKeyEnc()}) ON CONFLICT DO NOTHING`
    for (const id of [USER, SECOND_USER]) {
      await sql`INSERT INTO "user"(id, tenant_id, entra_object_id, idp_user_id, email, display_name) VALUES (${id}, ${TENANT}, ${id}, ${id}, ${`${id}@example.com`}, 'Quota tester') ON CONFLICT DO NOTHING`
    }
    catalogSnapshot = await sql<CatalogRow[]>`SELECT id, data, fetched_at FROM models_dev_catalog`
    await sql`DELETE FROM models_dev_catalog`
    await sql`INSERT INTO models_dev_catalog(data, fetched_at) VALUES ('{"test-provider":{"id":"test-provider","name":"Test provider","models":{"catalog-model":{"id":"catalog-model","name":"Catalog model","cost":{"input":1,"output":2,"cache_read":1,"cache_write":3}}}}}'::jsonb, now())`
    await sql`INSERT INTO llm_config(tenant_id, provider_id, model_id, enabled, pricing) VALUES (${TENANT}, 'test-provider', 'test-model', true, '{"inputPerMillion":1,"outputPerMillion":2,"cacheReadPerMillion":1,"cacheWritePerMillion":3}'::jsonb)`
    const module = await import("./token-limit-reservation")
    reserve = module.reserveTokenLimit
    settle = module.settleTokenLimit
    record = (await import("./usage-ledger")).recordUsageEntry
    reserveIntegration = (await import("./gateway-budget-reservation")).reserveGatewayBudget
    await sql`INSERT INTO integration_access_key(id, tenant_id, acting_user_id, token_hash, label, created_by) VALUES (${KEY}, ${TENANT}, ${USER}, ${`quota-test-key-hash-${RUN}`}, 'Quota test', ${USER})`
  })
  afterAll(async () => {
    if (sql) {
      for (const table of [
        "token_usage_event",
        "token_usage_daily",
        "token_limit_reservation",
        "token_limit",
        "gateway_budget_reservation",
        "gateway_budget_policy",
        "user_department_membership",
        "integration_access_key",
        "llm_config",
        "department",
      ]) {
        await sql`DELETE FROM ${sql(table)} WHERE tenant_id = ${TENANT}`
      }
      await sql`DELETE FROM tenant WHERE id = ${TENANT}`
      await sql`DELETE FROM models_dev_catalog`
      for (const row of catalogSnapshot) {
        await sql`INSERT INTO models_dev_catalog(id, data, fetched_at) VALUES (${row.id}, ${sql.json(row.data)}, ${row.fetched_at})`
      }
    }
    await sql?.end()
  })
  beforeEach(async () => {
    await sql`DELETE FROM token_usage_event WHERE tenant_id = ${TENANT}`
    await sql`DELETE FROM token_usage_daily WHERE tenant_id = ${TENANT}`
    await sql`DELETE FROM token_limit_reservation WHERE tenant_id = ${TENANT}`
    await sql`DELETE FROM token_limit WHERE tenant_id = ${TENANT}`
    await sql`DELETE FROM gateway_budget_reservation WHERE tenant_id = ${TENANT}`
    await sql`DELETE FROM gateway_budget_policy WHERE tenant_id = ${TENANT}`
    await sql`DELETE FROM user_department_membership WHERE tenant_id = ${TENANT}`
  })

  const input = (userId = USER) => ({
    tenantId: TENANT,
    userId,
    roleIds: [],
    idempotencyKey: crypto.randomUUID(),
    provider: "test-provider",
    model: "test-model",
    estimatedInputTokens: 40,
    estimatedOutputTokens: 20,
  })
  async function limit(maxTokens = 100) {
    await sql`INSERT INTO token_limit(tenant_id, name, target, period, limit_type, max_tokens, starts_at, enabled) VALUES (${TENANT}, 'Test cap', 'global', 'daily', 'tokens', ${maxTokens}, now() - interval '1 hour', true)`
  }

  it("admits only one concurrent request when two reservations exceed the remaining budget", async () => {
    await limit()
    const results = await Promise.all(Array.from({ length: 6 }, () => reserve(input())))
    expect(results.filter((r) => r.allowed)).toHaveLength(1)
    expect(results.filter((r) => !r.allowed)).toHaveLength(5)
  })

  it("returns the same reservation for retries and rejects a reused Idempotency-Key with a different request", async () => {
    await limit()
    const request = input()
    const result = await reserve(request)
    expect(result.allowed).toBe(true)
    expect(await reserve(request)).toMatchObject({ allowed: true, idempotent: true })
    expect(await reserve({ ...request, estimatedOutputTokens: 21 })).toMatchObject({
      allowed: false,
      reason: "idempotency_key_reused",
    })
  })

  it("retains unknown settlement, enforces ownership and reconciles a recorded event exactly once", async () => {
    await limit()
    const admitted = await reserve(input())
    if (!admitted.allowed || !("reservationId" in admitted)) throw new Error("reservation missing")
    const reservationId = admitted.reservationId
    expect(
      await settle({
        tenantId: TENANT,
        userId: SECOND_USER,
        reservationId,
        actualInputTokens: 1,
        actualOutputTokens: 1,
      }),
    ).toMatchObject({ settled: false })
    expect(
      await settle({
        tenantId: TENANT,
        userId: USER,
        reservationId,
        actualInputTokens: null,
        actualOutputTokens: null,
      }),
    ).toMatchObject({ settled: false })
    expect((await reserve(input())).allowed).toBe(false)
    await settle({ tenantId: TENANT, userId: USER, reservationId, actualInputTokens: 10, actualOutputTokens: 5 })
    const entry = {
      tenantId: TENANT,
      userId: USER,
      agentId: null,
      usageSource: "tui" as const,
      sessionId: null,
      traceId: crypto.randomUUID(),
      model: "test-model",
      provider: "test-provider",
      inputTokens: 7,
      outputTokens: 5,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 3,
      costMicroCents: 0,
      latencyMs: 20,
      eventTime: new Date(),
      reservationId,
      measurementSource: "reported" as const,
    }
    await record(entry)
    expect(await record(entry)).toMatchObject({ duplicate: true })
    await sql`UPDATE token_limit SET max_tokens = 75 WHERE tenant_id = ${TENANT}`
    expect((await reserve(input())).allowed).toBe(true)
    expect((await reserve(input())).allowed).toBe(false)
    const [event] =
      await sql`SELECT pricing_status, pricing_source, cache_write_tokens, cost_micro_cents FROM token_usage_event WHERE tenant_id = ${TENANT}`
    expect(event!.pricing_status).toBe("priced")
    expect(Number(event!.cost_micro_cents)).toBe(2600)
  })

  it("charges a department cap across concurrent different users", async () => {
    await sql`INSERT INTO department(id, tenant_id, name, code, cost_centre, path) VALUES (${DEPARTMENT}, ${TENANT}, 'Engineering', 'ENG', 'ENG', '/engineering') ON CONFLICT DO NOTHING`
    for (const user of [USER, SECOND_USER]) {
      await sql`INSERT INTO user_department_membership(tenant_id, user_id, department_id, is_primary, effective_from) VALUES (${TENANT}, ${user}, ${DEPARTMENT}, true, now() - interval '1 day')`
    }
    await sql`INSERT INTO token_limit(tenant_id, name, target, department_id, period, limit_type, max_tokens, starts_at, enabled) VALUES (${TENANT}, 'Department cap', 'department', ${DEPARTMENT}, 'daily', 'tokens', 100, now() - interval '1 hour', true)`
    const results = await Promise.all([reserve(input(USER)), reserve(input(SECOND_USER))])
    expect(results.filter((r) => r.allowed)).toHaveLength(1)
  })

  it("shares quota atomically between integration and ordinary requests", async () => {
    await limit()
    const results = await Promise.all([
      reserve(input()),
      reserveIntegration({ ...input(), integrationAccessKeyId: KEY }),
    ])
    expect(results.filter((r) => r.allowed)).toHaveLength(1)
    const [held] = await sql`SELECT count(*)::int AS n FROM token_limit_reservation WHERE tenant_id = ${TENANT}`
    expect(held!.n).toBe(1)
  })

  it("atomically enforces a supplied additional cost limit without ordinary token policies", async () => {
    const additionalCostLimits = [{ id: randomUUID(), name: "Additional monthly budget", maxCostMicroCents: 20000 }]
    const results = await Promise.all(
      Array.from({ length: 4 }, () => reserve({ ...input(SECOND_USER), additionalCostLimits })),
    )
    expect(results.filter((result) => result.allowed)).toHaveLength(1)
    expect(results.filter((result) => !result.allowed)).toHaveLength(3)
    expect(await reserve(input(USER))).toMatchObject({ allowed: true, noPolicy: true })
  })

  it("keeps estimated usage linked without releasing a conservative hold", async () => {
    await limit()
    const admitted = await reserve(input())
    if (!admitted.allowed || !("reservationId" in admitted)) throw new Error("reservation missing")
    await record({
      tenantId: TENANT,
      userId: USER,
      agentId: null,
      usageSource: "tui",
      sessionId: null,
      traceId: crypto.randomUUID(),
      model: "test-model",
      provider: "test-provider",
      inputTokens: 1,
      outputTokens: 1,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costMicroCents: 0,
      latencyMs: 1,
      eventTime: new Date(),
      reservationId: admitted.reservationId,
      measurementSource: "estimated",
    })
    expect((await reserve(input())).allowed).toBe(false)
    const [daily] = await sql`SELECT estimated_request_count FROM token_usage_daily WHERE tenant_id = ${TENANT}`
    expect(daily!.estimated_request_count).toBe(1)
  })

  it("uses catalogue pricing for Community cost budgets and preserves the admission snapshot after prices change", async () => {
    await sql`INSERT INTO gateway_budget_policy(tenant_id, scope_type, integration_access_key_id, period_type, estimated_cost_limit_micro_cents, hard_limit_enabled, enabled) VALUES (${TENANT}, 'integration_key', ${KEY}, 'daily', 1000000, true, true)`
    const admitted = await reserveIntegration({ ...input(), model: "catalog-model", integrationAccessKeyId: KEY })
    if (!admitted.allowed || !("reservationId" in admitted)) throw new Error("reservation missing")
    await sql`INSERT INTO llm_config(tenant_id, provider_id, model_id, pricing) VALUES (${TENANT}, 'test-provider', 'catalog-model', '{"inputPerMillion":100,"outputPerMillion":200,"cacheReadPerMillion":100,"cacheWritePerMillion":300}'::jsonb)`
    const event = {
      tenantId: TENANT,
      userId: USER,
      agentId: null,
      usageSource: "integration" as const,
      sessionId: null,
      traceId: crypto.randomUUID(),
      model: "catalog-model",
      provider: "test-provider",
      inputTokens: 10,
      outputTokens: 5,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costMicroCents: 0,
      latencyMs: 1,
      eventTime: new Date(),
      reservationId: admitted.reservationId,
      measurementSource: "reported" as const,
    }
    await expect(record({ ...event, model: "wrong-model" })).rejects.toThrow("Reservation does not match usage")
    await record(event)
    const [row] =
      await sql`SELECT pricing_source, pricing_rates, cost_micro_cents, occurred_at, event_time, pricing_as_of FROM token_usage_event WHERE tenant_id = ${TENANT}`
    expect(row!.pricing_source).toBe("models_dev")
    expect(row!.pricing_rates.inputPerMillion).toBe(1)
    expect(Number(row!.cost_micro_cents)).toBe(2000)
    expect(row!.occurred_at.getTime()).toBe(event.eventTime.getTime())
    expect(row!.pricing_as_of.getTime()).toBe(row!.event_time.getTime())
    const [settled] =
      await sql`SELECT status, actual_cost_micro_cents FROM gateway_budget_reservation WHERE id = ${admitted.reservationId}`
    expect(settled!.status).toBe("settled")
    expect(Number(settled!.actual_cost_micro_cents)).toBe(2000)
  })
})
