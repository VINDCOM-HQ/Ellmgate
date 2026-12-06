import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import { readdirSync } from "node:fs"
import { join } from "node:path"
import {
  adoptDeploymentTenant,
  applyFile,
  assertThrowawayDatabase,
  boot,
  type DeploymentTenant,
} from "./gateway-request-log-pg-fixture"
import type { TransactionSql } from "postgres"
import type { Sql } from "./run-migrations"
import { MIGRATION_CHAIN_TIMEOUT_MS } from "../src/lib/server/pg-test-timeouts.test-fixture"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "../src/lib/server/scratch-postgres.test-fixture"

const TEST_URL = process.env.ENROLLMENT_MIGRATION_TEST_DATABASE_URL?.trim()
const APP_ROOT = join(import.meta.dir, "..")
const MIGRATION = "0222_enrollment_user_keys"
const ROLLBACK_PATH = join(APP_ROOT, "migrations", "rollback", `${MIGRATION}.down.sql`)
const LATER_MIGRATIONS = readdirSync(join(APP_ROOT, "migrations"))
  .filter((file) => file.endsWith(".sql") && file > `${MIGRATION}.sql`)
  .map((file) => file.replace(/\.sql$/, ""))
  .sort()
const LATER_ROLLBACKS = [...LATER_MIGRATIONS]
  .reverse()
  .map((name) => join(APP_ROOT, "migrations", "rollback", `${name}.down.sql`))
const MARKER = "migration-0222-suite"
const ROLE = `user_key_rls_${randomUUID().replaceAll("-", "")}`
const CONSTRAINTS = [
  "enrollment_activation_mak_check",
  "enrollment_activation_user_key_cap_check",
  "enrollment_activation_scope_check",
  "enrollment_token_mak_requirement_check",
  "tenant_user_key_settings_check",
  "enrollment_user_key_state_check",
  "enrollment_user_key_activation_fk",
  "enrollment_user_key_block_activation_fk",
  "agent_registration_enrollment_user_key_id_fk",
  "enrollment_user_key_owner_check",
] as const

type Fixture = { tenantId: string; userId: string; tokenId: string; activationId: string }

function b64(seed: string): string {
  return Buffer.from(seed.padEnd(32, "k").slice(0, 32)).toString("base64url")
}

async function columns(sql: Sql, table: string): Promise<string[]> {
  const rows = await sql`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ${table} ORDER BY column_name
  `
  return rows.map((row) => String(row.column_name))
}

async function constraintNames(sql: Sql): Promise<string[]> {
  const rows = await sql`SELECT conname FROM pg_constraint WHERE conname IN ${sql([...CONSTRAINTS])} ORDER BY conname`
  return rows.map((row) => String(row.conname))
}

async function tableExists(sql: Sql, table: string): Promise<boolean> {
  const rows = await sql`SELECT to_regclass(${`public.${table}`}) IS NOT NULL AS present`
  return Boolean(rows[0]?.present)
}

async function rejectedWith(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run()
    return null
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code && /^(23|42)/.test(code)) return code
    throw error
  }
}

async function seed(sql: Sql, tenantId: string, label: string): Promise<Fixture> {
  const userId = randomUUID()
  const tokenId = randomUUID()
  const activationId = randomUUID()
  await sql`
    INSERT INTO "user" ("id", "tenant_id", "entra_object_id", "idp_user_id", "email", "display_name")
    VALUES (${userId}, ${tenantId}, ${userId}, ${userId}, ${`${label}-${userId}@example.invalid`}, ${MARKER})
  `
  await sql`
    INSERT INTO "enrollment_token" (
      "id", "tenant_id", "token_class", "enrollment_key_enc", "label", "max_activations", "expires_at", "hourly_cap",
      "created_by"
    ) VALUES (
      ${tokenId}, ${tenantId}, 'bulk', 'ek2:sealed', ${`${MARKER}-${label}`}, 10, ${new Date(Date.now() + 3_600_000)}, 5,
      ${userId}
    )
  `
  await sql`
    INSERT INTO "enrollment_activation" ("id", "tenant_id", "token_id", "status", "device_key_pub", "device_key_thumbprint")
    VALUES (${activationId}, ${tenantId}, ${tokenId}, 'active', ${b64(`pub-${activationId}`)}, ${b64(`thumb-${activationId}`)})
  `
  return { tenantId, userId, tokenId, activationId }
}

function insertKey(
  sql: Sql | TransactionSql,
  fixture: Fixture,
  overrides: Partial<{
    id: string
    tenantId: string
    userId: string | null
    osAccount: string
    thumbprint: string
    binding: string
    status: string
    attestedAt: Date | null
    closedAt: Date | null
  }> = {},
) {
  const id = overrides.id ?? randomUUID()
  const status = overrides.status ?? "active"
  return sql`
    INSERT INTO "enrollment_user_key" (
      "id", "tenant_id", "activation_id", "user_id", "os_account", "key_pub", "key_thumbprint", "binding", "status",
      "attested_at", "closed_at"
    ) VALUES (
      ${id}, ${overrides.tenantId ?? fixture.tenantId}, ${fixture.activationId},
      ${overrides.userId === undefined ? fixture.userId : overrides.userId},
      ${overrides.osAccount ?? b64("os-a")}, ${b64(`key-${id}`)}, ${overrides.thumbprint ?? b64(`kt-${id}`)},
      ${overrides.binding ?? "asserted"}, ${status}, ${overrides.attestedAt ?? null},
      ${overrides.closedAt === undefined ? (status === "active" ? null : new Date()) : overrides.closedAt}
    )
  `
}

async function cleanup(sql: Sql, tenantIds: readonly string[]): Promise<void> {
  if (!(await tableExists(sql, "enrollment_user_key"))) return
  for (const tenantId of tenantIds) {
    await sql`DELETE FROM "enrollment_user_key" WHERE "tenant_id" = ${tenantId}`
    await sql`DELETE FROM "enrollment_token" WHERE "tenant_id" = ${tenantId} AND "label" LIKE ${MARKER + "%"}`
    await sql`DELETE FROM "user" WHERE "tenant_id" = ${tenantId} AND "display_name" = ${MARKER}`
  }
}

const scratchAvailable = TEST_URL ? await scratchPostgresAvailable() : false

describe.skipIf(!TEST_URL || !scratchAvailable)("migration 0222 enrolment user keys (scratch Postgres)", () => {
  let scratch: ScratchDatabase | undefined
  let sql: Sql
  let tenant: DeploymentTenant
  let foreignTenant = ""

  beforeAll(async () => {
    assertThrowawayDatabase(TEST_URL!)
    scratch = await createScratchDatabase(scratchDatabaseName("user_key_migration"), () => false)
    sql = scratch.sql
    await boot(sql, APP_ROOT)
    tenant = await adoptDeploymentTenant(sql)
    foreignTenant = randomUUID()
    await sql`
      INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "is_deployment_tenant", "audit_signing_key_enc")
      VALUES (${foreignTenant}, ${MARKER}, ${`${MARKER}-${foreignTenant}`}, ${foreignTenant}, ${foreignTenant}, false, ${await testAuditSigningKeyEnc()})
    `
    await sql.unsafe(`CREATE ROLE ${ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS`)
    await sql.unsafe(`GRANT USAGE ON SCHEMA public TO ${ROLE}`)
    await sql.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE}`)
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    if (!scratch) return
    await sql.unsafe(`DROP OWNED BY ${ROLE}`).catch(() => undefined)
    await sql.unsafe(`DROP ROLE IF EXISTS ${ROLE}`).catch(() => undefined)
    await scratch.drop()
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  it("adds the user-key tables, MAK, cap, scope, token and tenant columns", async () => {
    expect(await tableExists(sql, "enrollment_user_key")).toBe(true)
    expect(await tableExists(sql, "enrollment_user_key_block")).toBe(true)
    const activation = await columns(sql, "enrollment_activation")
    for (const column of [
      "mak_pub",
      "mak_thumbprint",
      "mak_protection",
      "mak_registered_at",
      "user_key_cap",
      "scope",
    ]) {
      expect(activation).toContain(column)
    }
    expect(await columns(sql, "enrollment_token")).toContain("mak_requirement")
    const tenantColumns = await columns(sql, "tenant")
    for (const column of [
      "require_enrolled_device_mode",
      "user_key_cap_default",
      "user_key_dormant_days",
      "attestation_max_age_hours",
    ]) {
      expect(tenantColumns).toContain(column)
    }
    expect(await columns(sql, "agent_registration")).toContain("enrollment_user_key_id")
    expect(await constraintNames(sql)).toEqual([...CONSTRAINTS].sort())
  })

  it("runs the deferred owner check as a definer with a pinned search path", async () => {
    const [fn] = await sql`
      SELECT prosecdef, proconfig FROM pg_proc WHERE proname = 'enrollment_user_key_owner_check'
    `
    expect(fn?.prosecdef).toBe(true)
    expect(fn?.proconfig).toEqual(["search_path=pg_catalog, public"])
  })

  it("forces row-level security with a restrictive deployment guard on both new tables", async () => {
    const tables = ["enrollment_user_key", "enrollment_user_key_block"]
    const rows = await sql`
      SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ${sql(tables)}
    `
    expect(rows).toHaveLength(2)
    expect(rows.every((row) => row.relrowsecurity && row.relforcerowsecurity)).toBe(true)
    const policies = await sql`
      SELECT tablename, policyname, permissive FROM pg_policies WHERE tablename IN ${sql(tables)}
      ORDER BY tablename, policyname
    `
    expect(policies.map((row) => `${row.tablename}:${row.policyname}:${row.permissive}`)).toEqual([
      "enrollment_user_key:enrollment_user_key_access:PERMISSIVE",
      "enrollment_user_key:enrollment_user_key_deployment_guard:RESTRICTIVE",
      "enrollment_user_key_block:enrollment_user_key_block_access:PERMISSIVE",
      "enrollment_user_key_block:enrollment_user_key_block_deployment_guard:RESTRICTIVE",
    ])
  })

  it("enforces the user-key state, binding, uniqueness and tenant consistency rules", async () => {
    const mine = await seed(sql, tenant.id, "rules")
    const foreign = await seed(sql, foreignTenant, "rules-foreign")
    expect(await rejectedWith(() => insertKey(sql, mine))).toBeNull()
    expect(await rejectedWith(() => insertKey(sql, mine))).toBe("23505")
    expect(
      await rejectedWith(() => sql.begin((tx) => insertKey(tx, mine, { osAccount: b64("os-b"), userId: null }))),
    ).toBe("23514")
    expect(
      await rejectedWith(() => insertKey(sql, mine, { osAccount: b64("os-c"), binding: "machine_attested" })),
    ).toBe("23514")
    expect(await rejectedWith(() => insertKey(sql, mine, { osAccount: b64("os-d"), binding: "hardware" }))).toBe(
      "23514",
    )
    expect(await rejectedWith(() => insertKey(sql, mine, { osAccount: b64("os-e"), status: "paused" }))).toBe("23514")
    expect(await rejectedWith(() => insertKey(sql, mine, { osAccount: b64("os-f"), closedAt: new Date() }))).toBe(
      "23514",
    )
    expect(
      await rejectedWith(() => insertKey(sql, mine, { osAccount: b64("os-g"), status: "revoked", closedAt: null })),
    ).toBe("23514")
    const reused = b64("reused-thumbprint")
    expect(
      await rejectedWith(() => insertKey(sql, mine, { osAccount: b64("os-h"), status: "revoked", thumbprint: reused })),
    ).toBeNull()
    expect(await rejectedWith(() => insertKey(sql, mine, { osAccount: b64("os-i"), thumbprint: reused }))).toBe("23505")
    expect(await rejectedWith(() => insertKey(sql, mine, { osAccount: b64("os-j"), tenantId: foreignTenant }))).toBe(
      "23503",
    )
    expect(
      await rejectedWith(
        () => sql`UPDATE "enrollment_activation" SET "user_key_cap" = 1001 WHERE "id" = ${mine.activationId}`,
      ),
    ).toBe("23514")
    expect(
      await rejectedWith(
        () =>
          sql`UPDATE "enrollment_activation" SET "mak_thumbprint" = ${b64("mak")} WHERE "id" = ${mine.activationId}`,
      ),
    ).toBe("23514")
    expect(
      await rejectedWith(() => sql`UPDATE "tenant" SET "user_key_dormant_days" = 6 WHERE "id" = ${tenant.id}`),
    ).toBe("23514")
    expect(
      await rejectedWith(
        () => sql`UPDATE "enrollment_token" SET "mak_requirement" = 'always' WHERE "id" = ${mine.tokenId}`,
      ),
    ).toBe("23514")
    await cleanup(sql, [tenant.id, foreign.tenantId])
  })

  it("refuses to delete a user who still has active keys and cascades activation deletes", async () => {
    const mine = await seed(sql, tenant.id, "cascade")
    await insertKey(sql, mine)
    expect(await rejectedWith(() => sql.begin((tx) => tx`DELETE FROM "user" WHERE "id" = ${mine.userId}`))).toBe(
      "23514",
    )
    await sql`UPDATE "enrollment_user_key" SET "status" = 'revoked', "closed_at" = now() WHERE "activation_id" = ${mine.activationId}`
    await sql`
      INSERT INTO "enrollment_user_key_block" ("tenant_id", "activation_id", "user_id")
      VALUES (${tenant.id}, ${mine.activationId}, ${mine.userId})
    `
    const blocked = await seed(sql, tenant.id, "cascade-other")
    await sql`
      INSERT INTO "enrollment_user_key_block" ("tenant_id", "activation_id", "user_id")
      VALUES (${tenant.id}, ${blocked.activationId}, ${mine.userId})
    `
    await sql`DELETE FROM "user" WHERE "id" = ${mine.userId}`
    const [orphan] = await sql`SELECT "user_id" FROM "enrollment_user_key" WHERE "activation_id" = ${mine.activationId}`
    expect(orphan?.user_id).toBeNull()
    expect(await sql`SELECT 1 FROM "enrollment_user_key_block" WHERE "user_id" = ${mine.userId}`).toHaveLength(0)
    await sql`DELETE FROM "enrollment_activation" WHERE "id" = ${mine.activationId}`
    expect(await sql`SELECT 1 FROM "enrollment_user_key" WHERE "activation_id" = ${mine.activationId}`).toHaveLength(0)
    await cleanup(sql, [tenant.id])
  })

  it("hides foreign-tenant negative-control rows from an ordinary role", async () => {
    const mine = await seed(sql, tenant.id, "rls")
    const foreign = await seed(sql, foreignTenant, "rls-foreign")
    await insertKey(sql, mine)
    await insertKey(sql, foreign)
    for (const fixture of [mine, foreign]) {
      await sql`
        INSERT INTO "enrollment_user_key_block" ("tenant_id", "activation_id", "user_id")
        VALUES (${fixture.tenantId}, ${fixture.activationId}, ${fixture.userId})
      `
    }
    await sql.begin(async (tx) => {
      await tx.unsafe(`SET LOCAL ROLE ${ROLE}`)
      const keys =
        await tx`SELECT "tenant_id" FROM "enrollment_user_key" WHERE "tenant_id" IN (${tenant.id}, ${foreignTenant})`
      expect(keys.map((row) => row.tenant_id)).toEqual([tenant.id])
      const blocks =
        await tx`SELECT "tenant_id" FROM "enrollment_user_key_block" WHERE "tenant_id" IN (${tenant.id}, ${foreignTenant})`
      expect(blocks.map((row) => row.tenant_id)).toEqual([tenant.id])
      await tx`SELECT set_config('app.tenant_id', ${foreignTenant}, true)`
      expect(await tx`SELECT 1 FROM "enrollment_user_key"`).toHaveLength(0)
      expect(await tx`SELECT 1 FROM "enrollment_user_key_block"`).toHaveLength(0)
    })
    const denied = await rejectedWith(() =>
      sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL ROLE ${ROLE}`)
        await insertKey(tx, foreign, { osAccount: b64("os-rls") })
      }),
    )
    expect(denied).toBe("42501")
    await cleanup(sql, [tenant.id, foreignTenant])
  })

  it("deletes a tenant that still has active user keys, blocks and bound registrations", async () => {
    const doomed = randomUUID()
    await sql`
      INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
      VALUES (${doomed}, ${MARKER}, ${`${MARKER}-${doomed}`}, ${doomed}, ${doomed}, ${await testAuditSigningKeyEnc()})
    `
    const fixture = await seed(sql, doomed, "doomed")
    const keyId = randomUUID()
    await insertKey(sql, fixture, { id: keyId })
    await sql`
      INSERT INTO "enrollment_user_key_block" ("tenant_id", "activation_id", "user_id")
      VALUES (${doomed}, ${fixture.activationId}, ${fixture.userId})
    `
    await sql`
      INSERT INTO "agent_registration" ("tenant_id", "user_id", "hostname", "agent_version", "enrollment_user_key_id")
      VALUES (${doomed}, ${fixture.userId}, 'doomed-host', '1.0.0', ${keyId})
    `
    expect(await rejectedWith(() => sql`DELETE FROM "tenant" WHERE "id" = ${doomed}`)).toBeNull()
    expect(await sql`SELECT 1 FROM "enrollment_user_key" WHERE "tenant_id" = ${doomed}`).toHaveLength(0)
  })

  it("clears only the user key from a registration when the key is deleted", async () => {
    const mine = await seed(sql, tenant.id, "registration-link")
    const keyId = randomUUID()
    await insertKey(sql, mine, { id: keyId, status: "revoked" })
    const [registration] = await sql`
      INSERT INTO "agent_registration" ("tenant_id", "user_id", "hostname", "agent_version", "enrollment_user_key_id")
      VALUES (${tenant.id}, ${mine.userId}, 'link-host', '1.0.0', ${keyId}) RETURNING "id"
    `
    await sql`DELETE FROM "enrollment_user_key" WHERE "id" = ${keyId}`
    const [after] =
      await sql`SELECT "tenant_id", "enrollment_user_key_id" FROM "agent_registration" WHERE "id" = ${registration!.id}`
    expect(after).toEqual({ tenant_id: tenant.id, enrollment_user_key_id: null })
    await sql`DELETE FROM "agent_registration" WHERE "id" = ${registration!.id}`
    await cleanup(sql, [tenant.id])
  })

  it(
    "is a no-op on a second boot",
    async () => {
      const mine = await seed(sql, tenant.id, "reboot")
      await insertKey(sql, mine)
      const before = await sql`SELECT * FROM "enrollment_user_key" WHERE "tenant_id" = ${tenant.id} ORDER BY "id"`
      for (let attempt = 0; attempt < 2; attempt += 1) {
        expect((await boot(sql, APP_ROOT)).pendingApplied).toEqual([])
      }
      expect(await sql`SELECT * FROM "enrollment_user_key" WHERE "tenant_id" = ${tenant.id} ORDER BY "id"`).toEqual(
        before,
      )
      await cleanup(sql, [tenant.id])
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  it(
    "rolls back to the 0221 shape on a populated database and re-applies on the next boot",
    async () => {
      const mine = await seed(sql, tenant.id, "rollback")
      await insertKey(sql, mine)
      for (const later of LATER_ROLLBACKS) await applyFile(sql, later)
      await applyFile(sql, ROLLBACK_PATH)
      expect(await tableExists(sql, "enrollment_user_key")).toBe(false)
      expect(await tableExists(sql, "enrollment_user_key_block")).toBe(false)
      expect(await tableExists(sql, "bot_revocation_event")).toBe(false)
      expect(await columns(sql, "enrollment_activation")).not.toContain("mak_thumbprint")
      expect(await columns(sql, "enrollment_token")).not.toContain("mak_requirement")
      expect(await columns(sql, "tenant")).not.toContain("require_enrolled_device")
      expect(await columns(sql, "agent_registration")).not.toContain("enrollment_user_key_id")
      const fn = await sql`SELECT 1 FROM pg_proc WHERE proname = 'enrollment_deployment_check'`
      expect(fn).toHaveLength(0)
      expect(await sql`SELECT 1 FROM "__migrations" WHERE "name" = ${MIGRATION}`).toHaveLength(0)
      const [activation] = await sql`SELECT "status" FROM "enrollment_activation" WHERE "id" = ${mine.activationId}`
      expect(activation?.status).toBe("active")
      const linkToken = randomUUID()
      const linkActivation = randomUUID()
      await sql`
        INSERT INTO "enrollment_token" (
          "id", "tenant_id", "token_class", "enrollment_key_enc", "label", "max_activations", "expires_at", "created_by"
        ) VALUES (
          ${linkToken}, ${tenant.id}, 'link', 'ek2:sealed', ${`${MARKER}-link`}, 1, ${new Date(Date.now() + 300_000)},
          ${mine.userId}
        )
      `
      await sql`
        INSERT INTO "enrollment_activation" ("id", "tenant_id", "token_id", "status", "device_key_pub", "device_key_thumbprint")
        VALUES (
          ${linkActivation}, ${tenant.id}, ${linkToken}, 'active', ${b64(`pub-${linkActivation}`)},
          ${b64(`thumb-${linkActivation}`)}
        )
      `

      const result = await boot(sql, APP_ROOT)
      expect(result.pendingApplied).toEqual([MIGRATION, ...LATER_MIGRATIONS])
      expect(await constraintNames(sql)).toEqual([...CONSTRAINTS].sort())
      const scopes = await sql`
        SELECT "id", "scope" FROM "enrollment_activation" WHERE "id" IN (${mine.activationId}, ${linkActivation})
      `
      expect(Object.fromEntries(scopes.map((row) => [String(row.id), row.scope]))).toEqual({
        [mine.activationId]: "machine",
        [linkActivation]: "user",
      })
      await cleanup(sql, [tenant.id])
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )
})
