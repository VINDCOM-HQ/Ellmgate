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
  console.warn("[local-admin resolve postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

let scratch: ScratchDatabase | undefined
let LocalAdmin: typeof import("./local-admin").LocalAdmin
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
  options: { readonly local: boolean; readonly enabled?: boolean },
): Promise<{ readonly id: string; readonly subject: string; readonly email: string }> {
  const id = randomUUID()
  const email = `${id}@example.test`
  const subject = options.local ? `local:${email}` : `idp-${id}`
  const enabled = options.enabled ?? true
  const source = options.local ? "local" : "oidc"
  await (await sql())`
    INSERT INTO "user" ("id", "tenant_id", "entra_object_id", "idp_user_id", "email", "display_name", "enabled", "auth_source")
    VALUES (${id}, ${tenantId}, ${subject}, ${subject}, ${email}, ${"Member"}, ${enabled}, ${source})
  `
  return { id, subject, email }
}

describe.skipIf(!available)("LocalAdmin.resolveLocalUser (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("local_resolve"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    LocalAdmin = (await import("./local-admin")).LocalAdmin
    tenant = await insertTenant("deployment")
    foreign = await insertTenant("foreign-control")
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("a browser-session subject of the form local:<email> resolves to the real user row", async () => {
    const member = await insertUser(tenant, { local: true })
    const identity = await LocalAdmin.resolveLocalUser({ tenantId: tenant, userId: member.subject })
    expect(identity?.userUuid).toBe(member.id)
    expect(identity?.userId).toBe(member.subject)
    expect(identity?.email).toBe(member.email)
  })

  test("a console uuid subject resolves to the same local user row", async () => {
    const member = await insertUser(tenant, { local: true })
    const identity = await LocalAdmin.resolveLocalUser({ tenantId: tenant, userId: member.id })
    expect(identity?.userUuid).toBe(member.id)
  })

  test("an IdP-sourced user, a disabled user and an unknown subject do not resolve", async () => {
    const idp = await insertUser(tenant, { local: false })
    const disabled = await insertUser(tenant, { local: true, enabled: false })
    expect(await LocalAdmin.resolveLocalUser({ tenantId: tenant, userId: idp.subject })).toBeNull()
    expect(await LocalAdmin.resolveLocalUser({ tenantId: tenant, userId: idp.id })).toBeNull()
    expect(await LocalAdmin.resolveLocalUser({ tenantId: tenant, userId: disabled.subject })).toBeNull()
    expect(await LocalAdmin.resolveLocalUser({ tenantId: tenant, userId: "local:nobody@example.test" })).toBeNull()
  })

  test("a user of a foreign tenant (negative control) never resolves here", async () => {
    const other = await insertUser(foreign, { local: true })
    expect(await LocalAdmin.resolveLocalUser({ tenantId: tenant, userId: other.subject })).toBeNull()
    expect(await LocalAdmin.resolveLocalUser({ tenantId: tenant, userId: other.id })).toBeNull()
  })
})
