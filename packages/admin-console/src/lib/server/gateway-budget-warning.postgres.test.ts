import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes, randomUUID } from "node:crypto"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"
import { MIGRATION_CHAIN_TIMEOUT_MS } from "./pg-test-timeouts.test-fixture"

const available = await scratchPostgresAvailable()
if (!available) console.warn("[budget warning postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

const TENANT = randomUUID()
const FOREIGN = randomUUID()
const APP_ROLE = `budget_warning_app_${randomBytes(6).toString("hex")}`
const APP_PASSWORD = randomBytes(18).toString("hex")
const ORIGINAL_DATABASE_URL = process.env.DATABASE_URL
const PERIOD_START = new Date(Date.UTC(2026, 10, 28))

let scratch: ScratchDatabase | undefined

function appUrl(base: string): string {
  const url = new URL(base)
  url.username = APP_ROLE
  url.password = APP_PASSWORD
  return url.toString()
}

async function seedWarning(tenantId: string, label: string): Promise<string> {
  const sql = scratch!.sql
  await sql`
    INSERT INTO tenant (id, name, slug, entra_directory_id, idp_directory_id, audit_signing_key_enc)
    VALUES (${tenantId}, ${label}, ${`${label}-${tenantId}`}, ${tenantId}, ${tenantId}, ${await testAuditSigningKeyEnc()})
  `
  const [policy] = await sql<{ id: string }[]>`
    INSERT INTO gateway_budget_policy (tenant_id, scope_type, period_type, token_limit, hard_limit_enabled, enabled)
    VALUES (${tenantId}, 'tenant', 'daily', 1, false, true)
    RETURNING id
  `
  await sql`
    INSERT INTO gateway_budget_warning (tenant_id, policy_id, period_start, limit_kind)
    VALUES (${tenantId}, ${policy!.id}, ${PERIOD_START.toISOString()}::timestamptz, 'tokens')
  `
  return policy!.id
}

describe.skipIf(!available)("soft budget warnings read under row-level security", () => {
  let policyId = ""

  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("budget_warning"), () => true)
    await scratch.migrate()
    const sql = scratch.sql
    await sql.unsafe(`CREATE ROLE "${APP_ROLE}" LOGIN PASSWORD '${APP_PASSWORD}' NOSUPERUSER NOBYPASSRLS`)
    await sql.unsafe(`GRANT USAGE ON SCHEMA public TO "${APP_ROLE}"`)
    await sql.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${APP_ROLE}"`)
    policyId = await seedWarning(TENANT, "budget")
    await seedWarning(FOREIGN, "foreign")
    process.env.DATABASE_URL = appUrl(scratch.url)
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    if (!scratch) return
    const url = new URL(scratch.url)
    process.env.DATABASE_URL = ORIGINAL_DATABASE_URL
    await scratch.drop()
    url.pathname = "/postgres"
    const { default: connect } = await import("postgres")
    const admin = connect(url.toString(), { max: 1, onnotice: () => {} })
    try {
      await admin.unsafe(`DROP ROLE IF EXISTS "${APP_ROLE}"`)
    } finally {
      await admin.end()
    }
  }, 60_000)

  test("the app role is subject to row-level security", async () => {
    const { db } = await import("#db")
    const { sql } = await import("drizzle-orm")
    const [role] = Array.from(
      await db().execute(sql`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`),
    )
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false })
    expect(Array.from(await db().execute(sql`SELECT 1 FROM gateway_budget_warning`))).toHaveLength(0)
  })

  test("lists the tenant's reached soft budgets and never a foreign-tenant negative control row", async () => {
    const { listCurrentBudgetWarnings } = await import("./gateway-budget-warning")
    const warnings = await listCurrentBudgetWarnings(TENANT, new Date(PERIOD_START.getTime() - 86_400_000))
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatchObject({
      policyId,
      periodStart: PERIOD_START.toISOString(),
      limitKind: "tokens",
    })
    expect(warnings[0]?.reachedAt).toEndWith("Z")
  })
})
