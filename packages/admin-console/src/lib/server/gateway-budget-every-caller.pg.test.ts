import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import postgres from "postgres"

const TEST_URL = process.env.USAGE_MIGRATION_TEST_DATABASE_URL?.trim()
const TENANT = randomUUID()
const USER = randomUUID()
const OTHER_USER = randomUUID()
const ROLE = randomUUID()
const PARENT_DEPARTMENT = randomUUID()
const CHILD_DEPARTMENT = randomUUID()
const KEY = randomUUID()
const ASSIGNED_KEY = randomUUID()
const SUBJECT_ROLE = randomUUID()
const RUN = TENANT.slice(0, 8)

type Reserve = typeof import("./gateway-budget-reservation").reserveCallerBudget
type ReserveKey = typeof import("./gateway-budget-reservation").reserveGatewayBudget
type Settle = typeof import("./gateway-budget-reservation").settleCallerBudget
type Record = typeof import("./usage-ledger").recordUsageEntry

describe.skipIf(!TEST_URL)("budget policies for every caller on throwaway PostgreSQL", () => {
  let sql: postgres.Sql
  let reserve: Reserve
  let reserveKey: ReserveKey
  let settle: Settle
  let record: Record

  beforeAll(async () => {
    const url = new URL(TEST_URL!)
    if (
      !url.pathname.includes("test") ||
      !["127.0.0.1", "localhost"].includes(url.hostname) ||
      process.env.DATABASE_URL !== TEST_URL
    )
      throw new Error("Throwaway local database required")
    sql = postgres(TEST_URL!, { max: 2, onnotice: () => {} })
    await sql`INSERT INTO tenant(id, name, slug, entra_directory_id, idp_directory_id, audit_signing_key_enc) VALUES (${TENANT}, 'Budget', ${`budget-test-${RUN}`}, ${TENANT}, ${TENANT}, ${await testAuditSigningKeyEnc()}) ON CONFLICT DO NOTHING`
    for (const id of [USER, OTHER_USER]) {
      await sql`INSERT INTO "user"(id, tenant_id, entra_object_id, idp_user_id, email, display_name) VALUES (${id}, ${TENANT}, ${id}, ${id}, ${`${id}@example.com`}, 'Budget tester') ON CONFLICT DO NOTHING`
    }
    await sql`INSERT INTO role(id, tenant_id, name, applicability) VALUES (${ROLE}, ${TENANT}, ${`Budget role ${RUN}`}, 'explicit_groups')`
    await sql`INSERT INTO department(id, tenant_id, name, code, cost_centre, path) VALUES (${PARENT_DEPARTMENT}, ${TENANT}, 'Engineering', ${`ENG${RUN}`}, 'ENG', '/engineering')`
    await sql`INSERT INTO department(id, tenant_id, name, code, cost_centre, path, parent_department_id) VALUES (${CHILD_DEPARTMENT}, ${TENANT}, 'Platform', ${`PLT${RUN}`}, 'PLT', '/engineering/platform', ${PARENT_DEPARTMENT})`
    await sql`INSERT INTO user_department_membership(tenant_id, user_id, department_id, is_primary, effective_from) VALUES (${TENANT}, ${USER}, ${CHILD_DEPARTMENT}, true, now() - interval '1 day')`
    await sql`INSERT INTO llm_config(tenant_id, provider_id, model_id, enabled, pricing) VALUES (${TENANT}, 'test-provider', 'test-model', true, '{"inputPerMillion":1,"outputPerMillion":2}'::jsonb)`
    await sql`INSERT INTO integration_access_key(id, tenant_id, acting_user_id, token_hash, label, created_by) VALUES (${KEY}, ${TENANT}, ${OTHER_USER}, ${`budget-test-key-hash-${RUN}`}, 'Budget test', ${USER})`
    await sql`INSERT INTO integration_access_key(id, tenant_id, acting_user_id, assigned_user_id, token_hash, label, created_by) VALUES (${ASSIGNED_KEY}, ${TENANT}, ${USER}, ${USER}, ${`budget-test-assigned-key-hash-${RUN}`}, 'Assigned budget test', ${USER})`
    await sql`INSERT INTO role(id, tenant_id, name, applicability) VALUES (${SUBJECT_ROLE}, ${TENANT}, ${`Budget subject role ${RUN}`}, 'explicit_subjects')`
    await sql`INSERT INTO role_subject_assignment(tenant_id, role_id, subject_id, source, assigned_by, reason) VALUES (${TENANT}, ${SUBJECT_ROLE}, ${USER}, 'manual', 'budget-test', 'budget test')`
    const module = await import("./gateway-budget-reservation")
    reserve = module.reserveCallerBudget
    reserveKey = module.reserveGatewayBudget
    settle = module.settleCallerBudget
    record = (await import("./usage-ledger")).recordUsageEntry
  })

  afterAll(async () => {
    if (sql) {
      for (const table of [
        "token_usage_event",
        "token_usage_daily",
        "token_limit_reservation",
        "gateway_budget_warning",
        "gateway_budget_reservation",
        "gateway_budget_policy",
        "role_subject_assignment",
        "user_department_membership",
        "integration_access_key",
        "llm_config",
      ]) {
        await sql`DELETE FROM ${sql(table)} WHERE tenant_id = ${TENANT}`
      }
      await sql`DELETE FROM department WHERE tenant_id = ${TENANT} AND parent_department_id IS NOT NULL`
      await sql`DELETE FROM department WHERE tenant_id = ${TENANT}`
      await sql`DELETE FROM role WHERE tenant_id = ${TENANT}`
    }
    await sql?.end()
  })

  beforeEach(async () => {
    await sql`DELETE FROM gateway_budget_warning WHERE tenant_id = ${TENANT}`
    await sql`DELETE FROM gateway_budget_reservation WHERE tenant_id = ${TENANT}`
    await sql`DELETE FROM gateway_budget_policy WHERE tenant_id = ${TENANT}`
    await sql`DELETE FROM token_limit_reservation WHERE tenant_id = ${TENANT}`
    await sql`DELETE FROM token_usage_event WHERE tenant_id = ${TENANT}`
    await sql`DELETE FROM token_usage_daily WHERE tenant_id = ${TENANT}`
  })

  const caller = (userId = USER, roleIds: string[] = []) => ({
    tenantId: TENANT,
    userId,
    roleIds,
    idempotencyKey: crypto.randomUUID(),
    provider: "test-provider",
    model: "test-model",
    estimatedInputTokens: 40,
    estimatedOutputTokens: 20,
  })

  async function policy(scope: string, column: string | null, id: string | null, hard = true, requestLimit = 1) {
    if (column == null) {
      await sql`INSERT INTO gateway_budget_policy(tenant_id, scope_type, period_type, request_limit, hard_limit_enabled, enabled) VALUES (${TENANT}, ${scope}, 'daily', ${requestLimit}, ${hard}, true)`
      return
    }
    await sql`INSERT INTO gateway_budget_policy(tenant_id, scope_type, ${sql(column)}, period_type, request_limit, hard_limit_enabled, enabled) VALUES (${TENANT}, ${scope}, ${id}, 'daily', ${requestLimit}, ${hard}, true)`
  }

  it("refuses a signed-in user over their user budget and leaves other users alone", async () => {
    await policy("user", "user_id", USER)
    expect(await reserve(caller())).toMatchObject({ allowed: true, idempotent: false })
    expect(await reserve(caller())).toMatchObject({ allowed: false, reason: "budget_exceeded" })
    expect(await reserve(caller(OTHER_USER))).toMatchObject({ allowed: true, noPolicy: true })
  })

  it("counts integration keys and signed-in users against one tenant budget", async () => {
    await policy("tenant", null, null, true, 2)
    expect((await reserveKey({ ...caller(), integrationAccessKeyId: KEY })).allowed).toBe(true)
    expect((await reserve(caller())).allowed).toBe(true)
    expect(await reserve(caller(OTHER_USER))).toMatchObject({ allowed: false, reason: "budget_exceeded" })
  })

  it("applies a user budget to integration keys that act as that user", async () => {
    await policy("user", "user_id", OTHER_USER)
    expect((await reserveKey({ ...caller(), integrationAccessKeyId: KEY })).allowed).toBe(true)
    expect(await reserve(caller(OTHER_USER))).toMatchObject({ allowed: false, reason: "budget_exceeded" })
  })

  it("applies the assigned user's role budget to a key acting for them, even when the key holds no such role", async () => {
    await policy("role", "role_id", SUBJECT_ROLE)
    expect((await reserveKey({ ...caller(), integrationAccessKeyId: ASSIGNED_KEY })).allowed).toBe(true)
    expect(await reserveKey({ ...caller(), integrationAccessKeyId: ASSIGNED_KEY })).toMatchObject({
      allowed: false,
      reason: "budget_exceeded",
    })
    expect(await reserve(caller(USER, [SUBJECT_ROLE]))).toMatchObject({ allowed: false, reason: "budget_exceeded" })
    expect((await reserveKey({ ...caller(), integrationAccessKeyId: KEY })).allowed).toBe(true)
  })

  it("applies a role budget only to callers holding the role", async () => {
    await policy("role", "role_id", ROLE)
    expect((await reserve(caller(USER, [ROLE]))).allowed).toBe(true)
    expect(await reserve(caller(OTHER_USER, [ROLE]))).toMatchObject({ allowed: false, reason: "budget_exceeded" })
    expect(await reserve(caller(OTHER_USER))).toMatchObject({ allowed: true, noPolicy: true })
  })

  it("applies a parent department budget to members of a child department", async () => {
    await policy("department", "department_id", PARENT_DEPARTMENT)
    expect((await reserve(caller())).allowed).toBe(true)
    expect(await reserve(caller())).toMatchObject({ allowed: false, reason: "budget_exceeded" })
    expect((await reserve(caller(OTHER_USER))).allowed).toBe(true)
  })

  it("admits exactly one of many concurrent callers when one request remains", async () => {
    await policy("tenant", null, null, true, 1)
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, index) => reserve(caller(index % 2 === 0 ? USER : OTHER_USER))),
    )
    expect(results.filter((result) => result.allowed)).toHaveLength(1)
    expect(results.filter((result) => !result.allowed)).toHaveLength(5)
  })

  it("returns the same reservation for a retry and refuses a reused key with a different request", async () => {
    await policy("user", "user_id", USER, true, 5)
    const request = caller()
    const first = await reserve(request)
    expect(first).toMatchObject({ allowed: true, idempotent: false })
    expect(await reserve(request)).toMatchObject({ allowed: true, idempotent: true })
    expect(await reserve({ ...request, estimatedOutputTokens: 21 })).toMatchObject({
      allowed: false,
      reason: "idempotency_key_reused",
    })
  })

  it("lets requests continue past a soft budget and warns and audits once per period", async () => {
    await policy("user", "user_id", USER, false, 1)
    const first = await reserve(caller())
    expect(first).toMatchObject({ allowed: true })
    if (!first.allowed || !("reservationId" in first)) throw new Error("reservation missing")
    expect(first.budgetWarning).toMatchObject({ scopeType: "user", periodType: "daily", limitKind: "requests" })
    const second = await reserve(caller())
    expect(second).toMatchObject({ allowed: true })
    if (!second.allowed || !("reservationId" in second)) throw new Error("reservation missing")
    expect(second.budgetWarning).toBeUndefined()
    const warnings = await sql`SELECT limit_kind FROM gateway_budget_warning WHERE tenant_id = ${TENANT}`
    expect(warnings.map((row) => row.limit_kind)).toEqual(["requests"])
    const audits =
      await sql`SELECT action, resource FROM audit_trail WHERE tenant_id = ${TENANT} AND action = 'gateway_budget.soft_limit_reached'`
    expect(audits).toHaveLength(1)
    expect(audits[0]!.resource).toBe("gateway_budget_policy")
  })

  it("warns only one concurrent caller when many reach a soft budget together", async () => {
    await policy("tenant", null, null, false, 1)
    const results = await Promise.all(Array.from({ length: 5 }, () => reserve(caller())))
    expect(results.every((result) => result.allowed)).toBe(true)
    const warned = results.filter((result) => result.allowed && "budgetWarning" in result && result.budgetWarning)
    expect(warned).toHaveLength(1)
  })

  it("settles a signed-in caller's budget reservation with its actual usage", async () => {
    await policy("user", "user_id", USER, true, 5)
    const admitted = await reserve(caller())
    if (!admitted.allowed || !("reservationId" in admitted)) throw new Error("reservation missing")
    expect(
      await settle({
        tenantId: TENANT,
        userId: OTHER_USER,
        reservationId: admitted.reservationId,
        actualInputTokens: 10,
        actualOutputTokens: 5,
      }),
    ).toMatchObject({ settled: false, reason: "reservation_not_found" })
    expect(
      await settle({
        tenantId: TENANT,
        userId: USER,
        reservationId: admitted.reservationId,
        actualInputTokens: 10,
        actualOutputTokens: 5,
      }),
    ).toMatchObject({ settled: true, idempotent: false })
    const [row] =
      await sql`SELECT status, actual_input_tokens::int AS actual_input_tokens FROM gateway_budget_reservation WHERE id = ${admitted.reservationId}`
    expect(row).toMatchObject({ status: "settled", actual_input_tokens: 10 })
  })

  it("records reported usage against a signed-in caller's budget reservation", async () => {
    await policy("user", "user_id", USER, true, 5)
    const admitted = await reserve(caller())
    if (!admitted.allowed || !("reservationId" in admitted)) throw new Error("reservation missing")
    await record({
      tenantId: TENANT,
      userId: USER,
      agentId: null,
      usageSource: "webui" as const,
      sessionId: null,
      traceId: crypto.randomUUID(),
      model: "test-model",
      provider: "test-provider",
      inputTokens: 12,
      outputTokens: 6,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costMicroCents: 0,
      latencyMs: 1,
      eventTime: new Date(),
      reservationId: admitted.reservationId,
      measurementSource: "reported" as const,
    })
    const [row] =
      await sql`SELECT status, actual_output_tokens::int AS actual_output_tokens FROM gateway_budget_reservation WHERE id = ${admitted.reservationId}`
    expect(row).toMatchObject({ status: "settled", actual_output_tokens: 6 })
  })
})
