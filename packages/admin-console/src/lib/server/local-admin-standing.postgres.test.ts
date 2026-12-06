import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"

const available = await scratchPostgresAvailable()
if (!available)
  console.warn("[local-admin standing postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

let scratch: ScratchDatabase | undefined
let standing: typeof import("./local-admin").LocalAdmin.accountStanding
let tenant = ""
let foreign = ""

async function sql() {
  if (!scratch) throw new Error("scratch database missing")
  return scratch.sql
}

async function insertTenant(label: string): Promise<string> {
  const id = randomUUID()
  await (await sql())`
    INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
    VALUES (${id}, ${label}, ${`${label}-${id}`}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})
  `
  return id
}

async function insertUser(
  tenantId: string,
  state: {
    readonly enabled?: boolean
    readonly suspended?: boolean
    readonly local?: boolean
    readonly mustChangePassword?: boolean
  } = {},
): Promise<{ readonly id: string; readonly subject: string }> {
  const id = randomUUID()
  const subject = `idp-${id}`
  await (await sql())`
    INSERT INTO "user" ("id", "tenant_id", "entra_object_id", "idp_user_id", "email", "display_name", "enabled", "suspended_at", "auth_source", "must_change_password")
    VALUES (${id}, ${tenantId}, ${subject}, ${subject}, ${`${id}@example.test`}, 'User', ${state.enabled ?? true},
      ${state.suspended ? new Date() : null}, ${state.local ? "local" : "oidc"}, ${state.mustChangePassword ?? false})
  `
  return { id, subject }
}

describe.skipIf(!available)("LocalAdmin.accountStanding (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("account_standing"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    standing = (await import("./local-admin")).LocalAdmin.accountStanding
    tenant = await insertTenant("deployment")
    foreign = await insertTenant("foreign-control")
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("an enabled local user is active by console id, an enabled IdP user by IdP subject", async () => {
    const local = await insertUser(tenant, { local: true })
    const idp = await insertUser(tenant)
    expect(await standing({ tenantId: tenant, userId: local.id })).toBe("active")
    expect(await standing({ tenantId: tenant, userId: idp.subject })).toBe("active")
  })

  test("a UUID subject matches only a local user's console id", async () => {
    const idp = await insertUser(tenant)
    expect(await standing({ tenantId: tenant, userId: idp.id })).toBe("refused")
    const uuidSubject = randomUUID()
    await (await sql())`
      INSERT INTO "user" ("id", "tenant_id", "entra_object_id", "idp_user_id", "email", "display_name")
      VALUES (${randomUUID()}, ${tenant}, ${uuidSubject}, ${uuidSubject}, ${`${uuidSubject}@example.test`}, 'User')
    `
    expect(await standing({ tenantId: tenant, userId: uuidSubject })).toBe("refused")
  })

  test("a disabled, suspended or deleted user is refused", async () => {
    const disabled = await insertUser(tenant, { enabled: false, local: true })
    const suspended = await insertUser(tenant, { suspended: true })
    expect(await standing({ tenantId: tenant, userId: disabled.id })).toBe("refused")
    expect(await standing({ tenantId: tenant, userId: suspended.subject })).toBe("refused")
    expect(await standing({ tenantId: tenant, userId: randomUUID() })).toBe("refused")
    expect(await standing({ tenantId: tenant, userId: "not-a-uuid-subject" })).toBe("refused")
  })

  test("a local user who must still change a temporary password is reported as such", async () => {
    const pending = await insertUser(tenant, { local: true, mustChangePassword: true })
    expect(await standing({ tenantId: tenant, userId: pending.id })).toBe("password_change_required")
    const disabled = await insertUser(tenant, { local: true, mustChangePassword: true, enabled: false })
    expect(await standing({ tenantId: tenant, userId: disabled.id })).toBe("refused")
  })

  test("a user of a foreign tenant (negative control) is never active here", async () => {
    const other = await insertUser(foreign, { local: true })
    expect(await standing({ tenantId: tenant, userId: other.id })).toBe("refused")
    expect(await standing({ tenantId: tenant, userId: other.subject })).toBe("refused")
  })
})
