import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"

const available = await scratchPostgresAvailable()
if (!available)
  console.warn("[console access holders postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

type Holders = (typeof import("./console-access-holders"))["ConsoleAccessHolders"]

let scratch: ScratchDatabase | undefined
let holders: Holders

function sql() {
  if (!scratch) throw new Error("scratch database missing")
  return scratch.sql
}

type Seeded = { readonly tenantId: string; readonly first: string; readonly second: string }

async function seedTwoGlobalAdministrators(): Promise<Seeded> {
  const tenantId = randomUUID()
  const roleId = randomUUID()
  const first = randomUUID()
  const second = randomUUID()
  await sql()`
    INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
    VALUES (${tenantId}, 'Acme', ${`acme-${tenantId}`}, ${tenantId}, ${tenantId}, ${await testAuditSigningKeyEnc()})
  `
  await sql()`
    INSERT INTO "user" ("id", "tenant_id", "entra_object_id", "idp_user_id", "email", "display_name")
    VALUES
      (${first}, ${tenantId}, ${`local:first-${first}`}, ${`local:first-${first}`}, ${`first-${first}@acme.test`}, 'First'),
      (${second}, ${tenantId}, ${`local:second-${second}`}, ${`local:second-${second}`}, ${`second-${second}@acme.test`}, 'Second')
  `
  await sql()`
    INSERT INTO "role" ("id", "tenant_id", "name", "permissions", "is_system", "applicability", "idp_group_ids", "entra_group_ids")
    VALUES (${roleId}, ${tenantId}, 'Global Administrator', ${sql().json({ console_access: true, manage_admin_roles: true })}, true, 'explicit_subjects', '[]', '[]')
  `
  await sql()`
    INSERT INTO "role_subject_assignment" ("tenant_id", "role_id", "subject_id", "status", "source", "assigned_by", "reason")
    VALUES
      (${tenantId}, ${roleId}, ${`local:first-${first}`}, 'active', 'admin_console', 'test', 'seed'),
      (${tenantId}, ${roleId}, ${`local:second-${second}`}, 'active', 'admin_console', 'test', 'seed')
  `
  return { tenantId, first, second }
}

async function disableUser(userId: string): Promise<void> {
  await sql()`UPDATE "user" SET "enabled" = false WHERE "id" = ${userId}`
}

async function settle(work: Promise<unknown>): Promise<string> {
  try {
    await work
    return "ok"
  } catch (error) {
    return (error as { code?: string }).code ?? "error"
  }
}

async function enabledCount(tenantId: string): Promise<number> {
  const [row] = await sql()<{ count: number }[]>`
    SELECT count(*)::int AS count FROM "user" WHERE "tenant_id" = ${tenantId} AND "enabled" = true
  `
  return row?.count ?? 0
}

describe.skipIf(!available)("ConsoleAccessHolders under concurrent requests", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("console_access_holders"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    holders = (await import("./console-access-holders")).ConsoleAccessHolders
  }, 120_000)

  afterAll(async () => {
    await scratch?.drop()
  })

  let seeded: Seeded

  beforeEach(async () => {
    seeded = await seedTwoGlobalAdministrators()
  })

  const removeHolder = (userId: string, serialised: boolean) => {
    const check = async () => {
      await holders.guard(seeded.tenantId, holders.withoutUser(userId))
      await Bun.sleep(150)
      await disableUser(userId)
    }
    return serialised ? holders.serialise(seeded.tenantId, check) : check()
  }

  test("without the lock, two removals that each look safe both go through and leave nobody", async () => {
    const outcomes = await Promise.all([
      settle(removeHolder(seeded.first, false)),
      settle(removeHolder(seeded.second, false)),
    ])
    expect(outcomes).toEqual(["ok", "ok"])
    expect(await enabledCount(seeded.tenantId)).toBe(0)
  })

  test("with the lock, the second removal re-checks after the first commits and is refused", async () => {
    const outcomes = await Promise.all([
      settle(removeHolder(seeded.first, true)),
      settle(removeHolder(seeded.second, true)),
    ])
    expect([...outcomes].sort()).toEqual(["console_access_last_holder", "ok"])
    expect(await enabledCount(seeded.tenantId)).toBe(1)
  })

  test("gives up with a retryable conflict instead of holding a connection while it waits", async () => {
    const holder = holders.serialise(seeded.tenantId, () => Bun.sleep(400))
    await Bun.sleep(50)
    expect(await settle(holders.serialise(seeded.tenantId, async () => "late", 1))).toBe(holders.BUSY_CODE)
    await holder
  })

  test("the lock is per tenant, so another tenant's change is not blocked", async () => {
    const other = await seedTwoGlobalAdministrators()
    const started = Date.now()
    await Promise.all([
      holders.serialise(seeded.tenantId, () => Bun.sleep(300)),
      holders.serialise(other.tenantId, () => Bun.sleep(300)),
    ])
    expect(Date.now() - started).toBeLessThan(550)
  })
})
