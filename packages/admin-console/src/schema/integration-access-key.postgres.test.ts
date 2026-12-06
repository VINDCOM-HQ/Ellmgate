import { afterAll, describe, expect, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"
import { SCRATCH_TEARDOWN_TIMEOUT_MS } from "#lib/server/pg-test-timeouts.test-fixture.ts"

const repoRoot = join(import.meta.dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")
const scratchDatabase = `admin_console_test_integration_key_${randomBytes(6).toString("hex")}`
const testRole = `integration_key_test_${randomBytes(6).toString("hex")}`
const testPassword = randomBytes(18).toString("hex")
const homeTenant = "55550000-0000-4000-8000-000000000001"
const foreignTenant = "66660000-0000-4000-8000-000000000002"

function configuredUrl(): URL | undefined {
  try {
    return new URL(process.env.DATABASE_URL ?? "")
  } catch {
    return undefined
  }
}

function maintenanceUrl(): string {
  const url = configuredUrl()
  if (!url) throw new Error("DATABASE_URL is not configured")
  url.pathname = "/postgres"
  return url.toString()
}

function scratchUrl(role?: { username: string; password: string }): string {
  const url = configuredUrl()
  if (!url) throw new Error("DATABASE_URL is not configured")
  url.pathname = `/${scratchDatabase}`
  if (role) {
    url.username = role.username
    url.password = role.password
  }
  return url.toString()
}

async function serverReachable(): Promise<boolean> {
  if (!configuredUrl() || !/test/i.test(configuredUrl()!.pathname)) return false
  const sql = postgres(maintenanceUrl(), { max: 1 })
  try {
    await sql`SELECT 1`
    return true
  } catch {
    return false
  } finally {
    await sql.end()
  }
}

const available = existsSync(migrationsDir) && (await serverReachable())

if (!available && process.env.ELLMGATE_REQUIRE_INTEGRATION_KEY_DB_TEST === "1") {
  throw new Error(
    "Required integration access key PostgreSQL proof cannot run: configure a reachable test DATABASE_URL",
  )
}

if (!available) {
  console.warn("[integration-access-key.postgres] skipped — needs reachable Postgres with a test DATABASE_URL")
}

async function cleanup(): Promise<void> {
  const admin = postgres(maintenanceUrl(), { max: 1 })
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS "${scratchDatabase}" WITH (FORCE)`)
    await admin.unsafe(`DROP ROLE IF EXISTS "${testRole}"`)
  } finally {
    await admin.end()
  }
}

describe.skipIf(!available)("integration access key RLS and rotation — real Postgres", () => {
  afterAll(cleanup, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test("tenant context gates CRUD and rotation replaces only the persisted hash", async () => {
    const maintenance = postgres(maintenanceUrl(), { max: 1 })
    try {
      await maintenance.unsafe(`CREATE ROLE "${testRole}" LOGIN PASSWORD '${testPassword}'`)
      await maintenance.unsafe(`CREATE DATABASE "${scratchDatabase}"`)
    } finally {
      await maintenance.end()
    }

    const owner = postgres(scratchUrl(), { max: 1 })
    const { initDbForScripts } = await import("#db")
    initDbForScripts(scratchUrl())
    const { runAutoMigrations } = await import("../lib/server/auto-migrate")
    await runAutoMigrations()

    const applied = await owner`SELECT name FROM __migrations WHERE name = '0169_integration_access_key_rotation'`
    expect(applied).toHaveLength(1)
    const beforeRestart = await owner`
      SELECT polname FROM pg_policy
      WHERE polrelid = 'public.integration_access_key'::regclass
        AND polname = 'integration_access_key_tenant_isolation'
    `
    await runAutoMigrations()
    const afterRestart = await owner`
      SELECT polname FROM pg_policy
      WHERE polrelid = 'public.integration_access_key'::regclass
        AND polname = 'integration_access_key_tenant_isolation'
    `
    expect(beforeRestart).toHaveLength(1)
    expect(afterRestart).toEqual(beforeRestart)

    const homeUser = randomUUID()
    const foreignUser = randomUUID()
    const homeKey = randomUUID()
    const foreignKey = randomUUID()
    const initialHash = randomBytes(32).toString("hex")
    const foreignHash = randomBytes(32).toString("hex")

    await owner.begin(async (tx) => {
      await tx`SELECT set_config('app.rls_bypass', 'true', true)`
      await tx`
        INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
        VALUES
          (${homeTenant}, 'Home', 'key-home', ${homeTenant}, ${homeTenant}, ${await testAuditSigningKeyEnc()}),
          (${foreignTenant}, 'Foreign control', 'key-foreign', ${foreignTenant}, ${foreignTenant}, ${await testAuditSigningKeyEnc()})
      `
      await tx`
        INSERT INTO "user" ("id", "tenant_id", "entra_object_id", "idp_user_id", "email", "display_name")
        VALUES
          (${homeUser}, ${homeTenant}, ${homeUser}, ${homeUser}, 'home@example.test', 'Home user'),
          (${foreignUser}, ${foreignTenant}, ${foreignUser}, ${foreignUser}, 'foreign@example.test', 'Foreign user')
      `
      await tx`
        INSERT INTO "integration_access_key"
          ("id", "tenant_id", "acting_user_id", "assigned_user_id", "token_hash", "label", "role_ids", "allowed_model_ids", "ip_allowlist", "created_by")
        VALUES
          (${homeKey}, ${homeTenant}, ${homeUser}, ${homeUser}, ${initialHash}, 'home-key', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, ${homeUser}),
          (${foreignKey}, ${foreignTenant}, ${foreignUser}, ${foreignUser}, ${foreignHash}, 'foreign-key', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, ${foreignUser})
      `
    })
    await owner.unsafe(`GRANT USAGE ON SCHEMA public TO "${testRole}"`)
    await owner.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON "integration_access_key" TO "${testRole}"`)

    const scoped = postgres(scratchUrl({ username: testRole, password: testPassword }), { max: 1 })
    expect(await scoped`SELECT "id" FROM "integration_access_key"`).toHaveLength(0)

    await scoped.begin(async (tx) => {
      await tx`SELECT set_config('app.tenant_id', ${homeTenant}, true)`
      await tx`SELECT set_config('app.rls_bypass', 'false', true)`
      expect(await tx`SELECT "id" FROM "integration_access_key" WHERE "token_hash" = ${foreignHash}`).toHaveLength(0)
      expect(
        await tx`UPDATE "integration_access_key" SET "label" = 'blocked' WHERE "id" = ${foreignKey} RETURNING "id"`,
      ).toHaveLength(0)

      const ownKey = randomUUID()
      await tx`
        INSERT INTO "integration_access_key"
          ("id", "tenant_id", "acting_user_id", "assigned_user_id", "token_hash", "label", "role_ids", "allowed_model_ids", "ip_allowlist", "created_by")
        VALUES (${ownKey}, ${homeTenant}, ${homeUser}, ${homeUser}, ${randomBytes(32).toString("hex")}, 'own-crud', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, ${homeUser})
      `
      expect(
        await tx`UPDATE "integration_access_key" SET "label" = 'own-updated' WHERE "id" = ${ownKey} RETURNING "id"`,
      ).toHaveLength(1)
      expect(await tx`DELETE FROM "integration_access_key" WHERE "id" = ${ownKey} RETURNING "id"`).toHaveLength(1)
    })

    await expect(
      scoped.begin(async (tx) => {
        await tx`SELECT set_config('app.tenant_id', ${homeTenant}, true)`
        await tx`SELECT set_config('app.rls_bypass', 'false', true)`
        await tx`
          INSERT INTO "integration_access_key"
            ("id", "tenant_id", "acting_user_id", "token_hash", "label", "role_ids", "allowed_model_ids", "ip_allowlist", "created_by")
          VALUES (${randomUUID()}, ${foreignTenant}, ${homeUser}, ${randomBytes(32).toString("hex")}, 'cross-tenant', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, ${homeUser})
        `
      }),
    ).rejects.toThrow()
    await scoped.end()

    const { hashIntegrationToken, rotateIntegrationKeyToken } = await import("../lib/server/integration-access-key")
    const rotated = await rotateIntegrationKeyToken({ keyId: homeKey, tenantId: homeTenant })
    expect(rotated.row.id).toBe(homeKey)
    expect(rotated.plaintextToken).toStartWith("igk_")
    expect(rotated.row.tokenHash).toBe(await hashIntegrationToken(rotated.plaintextToken))
    expect(rotated.row.tokenHash).not.toBe(initialHash)
    expect(rotated.row.rotatedAt).toBeInstanceOf(Date)

    const { reserveGatewayBudget, settleGatewayBudget } = await import("../lib/server/gateway-budget-reservation")
    const { upsertGatewayBudgetRequestCountPolicy } = await import("../lib/server/gateway-budget-policy-store")
    const policy = await upsertGatewayBudgetRequestCountPolicy({
      tenantId: homeTenant,
      integrationAccessKeyId: homeKey,
      periodType: "daily",
      requestLimit: 1,
      tokenLimit: null,
      estimatedCostLimitMicroCents: null,
    })
    expect(policy.ok).toBe(true)
    expect(
      await upsertGatewayBudgetRequestCountPolicy({
        tenantId: homeTenant,
        integrationAccessKeyId: foreignKey,
        periodType: "daily",
        requestLimit: 1,
      }),
    ).toEqual({ ok: false, reasonCode: "invalid_integration_access_key" })

    const requestA = randomUUID()
    const requestB = randomUUID()
    const reserveInput = (idempotencyKey: string) => ({
      tenantId: homeTenant,
      integrationAccessKeyId: homeKey,
      idempotencyKey,
      provider: "openai",
      model: "gpt-test",
      estimatedInputTokens: null,
      estimatedOutputTokens: null,
    })
    const concurrent = await Promise.all([
      reserveGatewayBudget(reserveInput(requestA)),
      reserveGatewayBudget(reserveInput(requestB)),
    ])
    const allowed = concurrent.filter((result) => result.allowed)
    const denied = concurrent.filter((result) => !result.allowed)
    expect(allowed).toHaveLength(1)
    expect(denied).toHaveLength(1)
    expect(denied[0]).toMatchObject({ allowed: false, reason: "budget_exceeded" })
    expect(allowed[0]).toMatchObject({ requiresOutputBound: false })

    const winnerRequest = concurrent[0]!.allowed ? requestA : requestB
    const winner = allowed[0]!
    expect(await reserveGatewayBudget(reserveInput(winnerRequest))).toMatchObject({
      allowed: true,
      reservationId: "reservationId" in winner ? winner.reservationId : undefined,
      idempotent: true,
      requiresOutputBound: false,
    })
    expect(await reserveGatewayBudget({ ...reserveInput(winnerRequest), model: "different" })).toMatchObject({
      allowed: false,
      reason: "idempotency_key_reused",
    })
    if ("reservationId" in winner) {
      expect(
        await settleGatewayBudget({
          tenantId: homeTenant,
          integrationAccessKeyId: foreignKey,
          reservationId: winner.reservationId,
          actualInputTokens: 1,
          actualOutputTokens: 1,
        }),
      ).toMatchObject({ settled: false, reason: "reservation_not_found" })
      expect(
        await settleGatewayBudget({
          tenantId: homeTenant,
          integrationAccessKeyId: homeKey,
          reservationId: winner.reservationId,
          actualInputTokens: null,
          actualOutputTokens: null,
        }),
      ).toMatchObject({ settled: false, reason: "actual_usage_unknown" })
      const settlement = {
        tenantId: homeTenant,
        integrationAccessKeyId: homeKey,
        reservationId: winner.reservationId,
        actualInputTokens: 10,
        actualOutputTokens: 5,
      }
      expect(await settleGatewayBudget(settlement)).toMatchObject({ settled: true, idempotent: false })
      expect(await settleGatewayBudget(settlement)).toMatchObject({ settled: true, idempotent: true })
    }
    expect(
      await upsertGatewayBudgetRequestCountPolicy({
        tenantId: homeTenant,
        integrationAccessKeyId: homeKey,
        periodType: "daily",
        requestLimit: null,
        tokenLimit: 1_000,
      }),
    ).toMatchObject({ ok: true })
    expect(
      await reserveGatewayBudget({
        ...reserveInput(randomUUID()),
        estimatedInputTokens: 10,
        estimatedOutputTokens: 10,
      }),
    ).toMatchObject({ allowed: true, requiresOutputBound: true })

    await owner.begin(async (tx) => {
      await tx`SELECT set_config('app.rls_bypass', 'true', true)`
      const [persisted] = await tx`SELECT * FROM "integration_access_key" WHERE "id" = ${homeKey}`
      expect(persisted!.id).toBe(homeKey)
      expect(persisted!.token_hash).toBe(rotated.row.tokenHash)
      expect(JSON.stringify(persisted)).not.toContain(rotated.plaintextToken)
    })

    await owner.end()
  }, 60_000)
})
