import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes, randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type postgres from "postgres"
import type { MailSettings } from "@vindcom/platform-core/schemas/mail-settings"
import * as actualEnv from "#runtime-env"
import { parseMigrationStatements } from "../../../../scripts/run-migrations"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "../scratch-postgres.test-fixture"
import { MIGRATION_CHAIN_TIMEOUT_MS, SCRATCH_TEARDOWN_TIMEOUT_MS } from "../pg-test-timeouts.test-fixture"

const migrationsDir = join(import.meta.dir, "../../../../migrations")
const migration = join(migrationsDir, "0281_mail_settings.sql")
const rollback = join(migrationsDir, "rollback/0281_mail_settings.down.sql")
const appRole = `mail_settings_rls_test_${randomBytes(6).toString("hex")}`
const TENANT_A = randomUUID()
const TENANT_B = randomUUID()
const PASSWORD = "Relay-secret-value-3e91"
const ENCRYPTION_KEY = randomBytes(32).toString("hex")

mock.module("#runtime-env", () => ({
  ...actualEnv,
  env: () => ({ ENCRYPTION_KEY }),
}))

const UPDATE: MailSettings.Update = {
  enabled: true,
  host: "smtp.corp.example",
  port: 587,
  security: "starttls",
  username: "ellmgate-console",
  password: PASSWORD,
  fromAddress: "console@corp.example",
  replyTo: "security@corp.example",
}

const available = await scratchPostgresAvailable()
if (!available)
  console.warn("[mail-settings-store.postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

async function applyFile(sql: postgres.Sql, path: string): Promise<void> {
  for (const statement of parseMigrationStatements(readFileSync(path, "utf8"))) {
    await sql.unsafe(statement)
  }
}

async function rejection(run: () => Promise<unknown>): Promise<{ code?: string; constraint?: string }> {
  try {
    await run()
  } catch (error) {
    const { code, constraint_name } = error as { code?: string; constraint_name?: string }
    return { code, constraint: constraint_name }
  }
  return {}
}

async function asTenant<T>(sql: postgres.Sql, tenantId: string, run: (tx: postgres.TransactionSql) => Promise<T>) {
  return sql.begin(async (tx) => {
    await tx.unsafe(`SET LOCAL ROLE "${appRole}"`)
    await tx`SELECT set_config('app.tenant_id', ${tenantId}, true)`
    return run(tx)
  })
}

describe.skipIf(!available)("mail settings against real PostgreSQL", () => {
  let scratch: ScratchDatabase | undefined
  let store: typeof import("./mail-settings-store")

  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("mail_settings"), () => true)
    await scratch.migrate()
    await scratch.sql.unsafe(`CREATE ROLE "${appRole}" NOLOGIN NOSUPERUSER NOBYPASSRLS`)
    await scratch.sql.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON "mail_settings" TO "${appRole}"`)
    for (const [id, slug] of [
      [TENANT_A, `mail-a-${randomBytes(3).toString("hex")}`],
      [TENANT_B, `mail-b-${randomBytes(3).toString("hex")}`],
    ] as const) {
      await scratch.sql`
        INSERT INTO tenant (id, name, slug, entra_directory_id, idp_directory_id, audit_signing_key_enc)
        VALUES (${id}, ${slug}, ${slug}, ${randomUUID()}, ${randomUUID()}, ${await testAuditSigningKeyEnc()})
      `
    }
    process.env.DATABASE_URL = scratch.url
    store = await import("./mail-settings-store")
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    await scratch?.sql.unsafe(`DROP OWNED BY "${appRole}"`).catch(() => undefined)
    await scratch?.sql.unsafe(`DROP ROLE IF EXISTS "${appRole}"`).catch(() => undefined)
    await scratch?.drop()
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test("starts unconfigured, then seals the password at rest and opens it only for sending", async () => {
    expect(await store.loadMailSettings(TENANT_A)).toEqual({
      enabled: false,
      host: null,
      port: 587,
      security: "starttls",
      username: null,
      passwordConfigured: false,
      fromAddress: null,
      replyTo: null,
      configured: false,
      updatedAt: null,
    })
    expect(await store.loadMailTransport(TENANT_A)).toBeNull()

    const saved = await store.saveMailSettings(TENANT_A, UPDATE, null)
    expect(saved.password).toBe("replaced")
    expect(saved.after).toMatchObject({
      enabled: true,
      host: "smtp.corp.example",
      passwordConfigured: true,
      configured: true,
    })
    expect(JSON.stringify(saved)).not.toContain(PASSWORD)

    const [raw] = await scratch!.sql`
      SELECT password_enc, row_to_json(mail_settings)::text AS whole FROM mail_settings WHERE tenant_id = ${TENANT_A}
    `
    expect(raw?.password_enc).toBeString()
    expect(raw?.whole).not.toContain(PASSWORD)

    expect(await store.loadMailTransport(TENANT_A)).toEqual({
      host: "smtp.corp.example",
      port: 587,
      security: "starttls",
      username: "ellmgate-console",
      password: PASSWORD,
      fromAddress: "console@corp.example",
      replyTo: "security@corp.example",
    })
    expect(await store.loadMailTransport(TENANT_B)).toBeNull()
    expect(await store.mailConfigured(TENANT_A)).toBe(true)
    expect(await store.mailConfigured(TENANT_B)).toBe(false)
  })

  test("keeps the password only for the same server, port and user name", async () => {
    const kept = await store.saveMailSettings(TENANT_A, { ...UPDATE, password: undefined }, null)
    expect(kept.password).toBe("kept")
    expect(kept.after.passwordConfigured).toBe(true)
    await expect(
      store.saveMailSettings(TENANT_A, { ...UPDATE, host: "smtp.attacker.example", password: undefined }, null),
    ).rejects.toMatchObject({ status: 400, code: "mail_password_reenter" })
    expect((await store.loadMailTransport(TENANT_A))?.host).toBe("smtp.corp.example")

    const cleared = await store.saveMailSettings(TENANT_A, { ...UPDATE, username: null, password: null }, null)
    expect(cleared.password).toBe("cleared")
    expect(cleared.after).toMatchObject({ username: null, passwordConfigured: false })
    expect((await store.loadMailTransport(TENANT_A))?.password).toBeNull()

    const off = await store.saveMailSettings(
      TENANT_A,
      { ...UPDATE, enabled: false, username: null, password: null },
      null,
    )
    expect(off.after.configured).toBe(false)
    expect(await store.loadMailTransport(TENANT_A)).toBeNull()
  })

  test("refuses to send with a password sealed for another tenant", async () => {
    await store.saveMailSettings(TENANT_A, UPDATE, null)
    await store.saveMailSettings(TENANT_B, { ...UPDATE, password: "other-tenant-password" }, null)
    const [sealedForB] = await scratch!.sql`SELECT password_enc FROM mail_settings WHERE tenant_id = ${TENANT_B}`
    await scratch!
      .sql`UPDATE mail_settings SET password_enc = ${sealedForB?.password_enc} WHERE tenant_id = ${TENANT_A}`
    expect(await store.loadMailTransport(TENANT_A)).toBeNull()
  })

  test("the database enforces the value checks", async () => {
    const values = { code: "23514", constraint: "mail_settings_values_check" }
    await scratch!.sql`DELETE FROM mail_settings WHERE tenant_id = ${TENANT_B}`
    for (const insert of [
      () => scratch!.sql`INSERT INTO mail_settings (tenant_id, enabled) VALUES (${TENANT_B}, true)`,
      () => scratch!.sql`INSERT INTO mail_settings (tenant_id, security) VALUES (${TENANT_B}, 'none')`,
      () => scratch!.sql`INSERT INTO mail_settings (tenant_id, port) VALUES (${TENANT_B}, 0)`,
      () => scratch!.sql`INSERT INTO mail_settings (tenant_id, password_enc) VALUES (${TENANT_B}, 'sealed')`,
      () =>
        scratch!
          .sql`INSERT INTO mail_settings (tenant_id, from_address) VALUES (${TENANT_B}, ${"a@b.example\r\nBcc: c@d.example"})`,
    ]) {
      expect(await rejection(insert)).toEqual(values)
    }
  })

  test("row level security keeps a foreign-tenant negative control out of reach", async () => {
    await scratch!.sql`DELETE FROM mail_settings WHERE tenant_id = ${TENANT_B}`
    await asTenant(scratch!.sql, TENANT_B, async (tx) => {
      await tx`INSERT INTO mail_settings (tenant_id, host, from_address) VALUES (${TENANT_B}, 'smtp.b.example', 'b@b.example')`
    })
    const seenByA = await asTenant(
      scratch!.sql,
      TENANT_A,
      (tx) => tx`SELECT tenant_id::text AS tenant FROM mail_settings`,
    )
    expect(seenByA.map((row) => row.tenant)).toEqual([TENANT_A])
    const updated = await asTenant(
      scratch!.sql,
      TENANT_A,
      (tx) => tx`UPDATE mail_settings SET host = 'smtp.evil.example' WHERE tenant_id = ${TENANT_B} RETURNING id`,
    )
    expect(updated.length).toBe(0)
    expect(
      await rejection(() =>
        asTenant(scratch!.sql, TENANT_A, (tx) => tx`INSERT INTO mail_settings (tenant_id) VALUES (${randomUUID()})`),
      ),
    ).toMatchObject({ code: "42501" })
  })

  test("the rollback removes the table and its migration record, and the migration applies again", async () => {
    await applyFile(scratch!.sql, rollback)
    const [table] = await scratch!.sql`SELECT to_regclass('public.mail_settings') AS name`
    expect(table?.name).toBeNull()
    const records = await scratch!.sql`SELECT name FROM "__migrations" WHERE name = '0281_mail_settings'`
    expect(records.length).toBe(0)
    await applyFile(scratch!.sql, migration)
    await applyFile(scratch!.sql, migration)
    const [again] = await scratch!.sql`SELECT to_regclass('public.mail_settings') AS name`
    expect(again?.name).toBe("mail_settings")
  })
})
