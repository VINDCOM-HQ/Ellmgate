import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"

const available = await scratchPostgresAvailable()
if (!available) console.warn("[token lifecycle postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

type Lifecycle = typeof import("./token-lifecycle")
type Repo = typeof import("./enrollment-repository")

let scratch: ScratchDatabase | undefined
let lifecycle: Lifecycle
let repo: Repo
let tenant = ""
let foreign = ""
const HOUR = 3_600_000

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

type TokenOptions = { readonly revoked?: boolean; readonly expiresInMs?: number }

async function insertToken(tenantId: string, options: TokenOptions = {}): Promise<string> {
  const id = randomUUID()
  const now = new Date()
  await (await sql())`
    INSERT INTO "enrollment_token" (
      "id", "tenant_id", "token_class", "enrollment_key_enc", "label", "max_activations", "hourly_cap",
      "expires_at", "revoked", "created_by", "created_at"
    ) VALUES (
      ${id}, ${tenantId}, 'bulk', 'ek2:test', 'lifecycle', 10, 100,
      ${new Date(now.getTime() + (options.expiresInMs ?? HOUR))}, ${options.revoked ?? false}, ${randomUUID()}, ${now}
    )
  `
  return id
}

async function activate(tenantId: string, tokenId: string, seed: string): Promise<void> {
  const pub = Buffer.from(seed.padEnd(32, "x").slice(0, 32)).toString("base64url")
  const thumbprint = Buffer.from(`t-${seed}`.padEnd(32, "y").slice(0, 32)).toString("base64url")
  const result = await repo.activateEnrollment({
    tokenId,
    tenantId,
    deviceKeyPub: pub,
    deviceKeyThumbprint: thumbprint,
    reported: { hostname: `host-${seed}`, platform: "linux", arch: "x64", agentVersion: null },
    clientAddress: "203.0.113.10",
    mak: null,
    now: new Date(),
  })
  expect(result.ok).toBe(true)
}

async function tokenExists(id: string): Promise<boolean> {
  const rows = await (await sql())`SELECT 1 FROM "enrollment_token" WHERE "id" = ${id}`
  return rows.length === 1
}

describe.skipIf(!available)("enrolment token lifecycle (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("token_lifecycle"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    lifecycle = await import("./token-lifecycle")
    repo = await import("./enrollment-repository")
    tenant = await insertTenant("deployment")
    foreign = await insertTenant("foreign-control")
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("revokes once and reports a repeat as already revoked", async () => {
    const id = await insertToken(tenant)
    const first = await lifecycle.revokeEnrollmentToken({ tenantId: tenant, id, actorUserId: null, now: new Date() })
    expect(first.kind).toBe("revoked")
    const second = await lifecycle.revokeEnrollmentToken({ tenantId: tenant, id, actorUserId: null, now: new Date() })
    expect(second.kind).toBe("already_revoked")
  })

  test("never revokes or deletes a foreign-tenant token", async () => {
    const id = await insertToken(foreign, { revoked: true })
    const now = new Date()
    expect((await lifecycle.revokeEnrollmentToken({ tenantId: tenant, id, actorUserId: null, now })).kind).toBe(
      "not_found",
    )
    expect((await lifecycle.deleteEnrollmentToken({ tenantId: tenant, id, now })).kind).toBe("not_found")
    expect(await tokenExists(id)).toBe(true)
  })

  test("refuses to delete an active token", async () => {
    const id = await insertToken(tenant)
    expect((await lifecycle.deleteEnrollmentToken({ tenantId: tenant, id, now: new Date() })).kind).toBe("active")
    expect(await tokenExists(id)).toBe(true)
  })

  test("deletes a revoked or expired token that enrolled no device", async () => {
    const revoked = await insertToken(tenant, { revoked: true })
    const expired = await insertToken(tenant, { expiresInMs: -HOUR })
    for (const id of [revoked, expired]) {
      expect((await lifecycle.deleteEnrollmentToken({ tenantId: tenant, id, now: new Date() })).kind).toBe("deleted")
      expect(await tokenExists(id)).toBe(false)
    }
  })

  test("keeps a revoked token whose devices are enrolled, revoked or unenrolled", async () => {
    const id = await insertToken(tenant)
    await activate(tenant, id, `dev-${id.slice(0, 8)}`)
    await (await sql())`UPDATE "enrollment_activation" SET "status" = 'unenrolled', "unenrolled_at" = now() WHERE "token_id" = ${id}`
    await lifecycle.revokeEnrollmentToken({ tenantId: tenant, id, actorUserId: null, now: new Date() })
    expect((await lifecycle.deleteEnrollmentToken({ tenantId: tenant, id, now: new Date() })).kind).toBe("has_devices")
    expect(await tokenExists(id)).toBe(true)
    const activations = await (await sql())`SELECT 1 FROM "enrollment_activation" WHERE "token_id" = ${id}`
    expect(activations.length).toBe(1)
  })

  test("counts devices per token in the tenant", async () => {
    const id = await insertToken(tenant)
    await activate(tenant, id, `cnt-${id.slice(0, 8)}`)
    const counts = await lifecycle.deviceCountsByToken(tenant, [id])
    expect(counts.get(id)).toBe(1)
    expect((await lifecycle.deviceCountsByToken(foreign, [id])).get(id)).toBeUndefined()
  })
})
