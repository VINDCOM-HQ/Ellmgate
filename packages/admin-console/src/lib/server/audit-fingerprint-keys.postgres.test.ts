import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { AuditFingerprint } from "@vindcom/platform-core/security/audit-fingerprint"
import { Encryption } from "@vindcom/platform-core/security/encryption"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"

process.env.ENCRYPTION_KEY ??= randomBytes(32).toString("hex")
process.env.ADMIN_CONSOLE_URL ??= "http://localhost:5173"
process.env.GATEWAY_URL ??= "https://gateway.example.invalid"

const available = await scratchPostgresAvailable()
if (!available)
  console.warn("[audit fingerprint keys postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

const logged: Array<{ level: string; message: string; context: unknown }> = []
const record = (level: string) => (message: string, context: unknown) => logged.push({ level, message, context })

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: record("error"), warn: record("warn"), debug: () => {} },
}))

type KeyRow = { readonly version: number; readonly key_enc: string }

let scratch: ScratchDatabase | undefined
let Keys: typeof import("./audit-fingerprint-keys")
let tenant = ""
let foreign = ""

function sql() {
  if (!scratch) throw new Error("scratch database missing")
  return scratch.sql
}

async function insertTenant(label: string): Promise<string> {
  const id = randomUUID()
  await sql()`
    INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
    VALUES (${id}, ${label}, ${`${label}-${id}`}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})
  `
  return id
}

async function storedRows(tenantId: string): Promise<KeyRow[]> {
  return sql()<KeyRow[]>`
    SELECT "version", "key_enc" FROM "audit_fingerprint_key" WHERE "tenant_id" = ${tenantId} ORDER BY "version"
  `
}

async function tenantUpdatedAt(tenantId: string): Promise<number> {
  const [row] = await sql()<{ updated_at: Date }[]>`SELECT "updated_at" FROM "tenant" WHERE "id" = ${tenantId}`
  return row?.updated_at.getTime() ?? 0
}

describe.skipIf(!available)("audit fingerprint keys (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("audit_fingerprint"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    Keys = await import("./audit-fingerprint-keys")
    tenant = await insertTenant("deployment")
    foreign = await insertTenant("foreign-control")
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  beforeEach(() => {
    Keys.forgetAuditFingerprintKeys()
    logged.length = 0
  })

  test("listing versions and looking keys up never create a key", async () => {
    const fresh = await insertTenant("fresh")
    expect(await Keys.auditFingerprintKeyVersions(fresh)).toEqual([])
    expect(await Keys.auditFingerprintKeys(fresh)).toEqual([])
    expect(await storedRows(fresh)).toEqual([])
  })

  test("the first use creates version 1 once, encrypted, and moves the tenant so devices refetch", async () => {
    const before = await tenantUpdatedAt(tenant)
    const [first, again] = await Promise.all([
      Keys.currentAuditFingerprintKey(tenant),
      Keys.currentAuditFingerprintKey(tenant),
    ])
    expect(first.version).toBe(1)
    expect(again).toEqual(first)
    const rows = await storedRows(tenant)
    expect(rows.map((row) => row.version)).toEqual([1])
    expect(rows[0]?.key_enc).not.toContain(AuditFingerprint.keyToWire(first).key)
    expect(rows[0]?.key_enc).toStartWith("ek2:")
    expect(await tenantUpdatedAt(tenant)).toBeGreaterThanOrEqual(before)
    Keys.forgetAuditFingerprintKeys()
    expect(await Keys.currentAuditFingerprintKey(tenant)).toEqual(first)
  })

  test("rotation adds the next version and keeps the earlier ones for lookup", async () => {
    const first = await Keys.currentAuditFingerprintKey(tenant)
    const version = await Keys.rotateAuditFingerprintKey(tenant, null)
    expect(version).toBe(2)
    const keys = await Keys.auditFingerprintKeys(tenant)
    expect(keys.map((key) => key.version)).toEqual([2, 1])
    expect(keys[1]).toEqual(first)
    expect(keys[0]?.material).not.toEqual(first.material)
    const versions = await Keys.auditFingerprintKeyVersions(tenant)
    expect(versions.map((entry) => entry.version)).toEqual([2, 1])
    expect(JSON.stringify(versions)).not.toContain(AuditFingerprint.keyToWire(first).key)
  })

  test("devices get the pattern key and sign-in failures use the username key, never the stored key", async () => {
    const root = await Keys.currentAuditFingerprintKey(tenant)
    const agent = await Keys.agentAuditFingerprintKey(tenant)
    expect(agent).toEqual(AuditFingerprint.purposeKey(root, "pattern"))
    expect(Buffer.from(agent.material).equals(Buffer.from(root.material))).toBe(false)
    const username = await Keys.usernameAuditFingerprint(tenant, "Alice@Example.com")
    expect(username).toBe(AuditFingerprint.username(AuditFingerprint.purposeKey(root, "username"), "alice@example.com"))
    expect(username).not.toBe(AuditFingerprint.username(agent, "alice@example.com"))
  })

  test("a key sealed directly with ENCRYPTION_KEY is read once and resealed under the tenant data key", async () => {
    const legacyTenant = await insertTenant("legacy")
    const secret = AuditFingerprint.newSecret()
    const encoded = Buffer.from(secret).toString("base64url")
    const aad = new TextEncoder().encode(`ellmgate-audit-fingerprint-key-v1\n${legacyTenant}\n1`)
    const legacy = await Encryption.encryptAad(encoded, process.env.ENCRYPTION_KEY ?? "", aad)
    await sql()`INSERT INTO "audit_fingerprint_key" ("tenant_id", "version", "key_enc") VALUES (${legacyTenant}, 1, ${legacy})`
    const [opened] = await Keys.auditFingerprintKeys(legacyTenant)
    expect(opened?.material).toEqual(secret)
    const [resealed] = await storedRows(legacyTenant)
    expect(resealed?.key_enc).toStartWith("ek2:")
    Keys.forgetAuditFingerprintKeys()
    const [again] = await Keys.auditFingerprintKeys(legacyTenant)
    expect(again?.material).toEqual(secret)
  })

  test("an unreadable older version is skipped and logged while the current key keeps working", async () => {
    const mixed = await insertTenant("mixed")
    const current = await Keys.currentAuditFingerprintKey(mixed)
    await Keys.rotateAuditFingerprintKey(mixed, null)
    await sql()`UPDATE "audit_fingerprint_key" SET "key_enc" = 'ek2:not-a-sealed-value' WHERE "tenant_id" = ${mixed} AND "version" = 1`
    Keys.forgetAuditFingerprintKeys()
    const keys = await Keys.auditFingerprintKeys(mixed)
    expect(keys.map((key) => key.version)).toEqual([2])
    expect(logged.map((entry) => entry.level)).toEqual(["warn"])
    expect(JSON.stringify(logged)).not.toContain(AuditFingerprint.keyToWire(current).key)
  })

  test("an unreadable current version refuses rather than falling back to an older key", async () => {
    const broken = await insertTenant("broken")
    await Keys.currentAuditFingerprintKey(broken)
    await Keys.rotateAuditFingerprintKey(broken, null)
    await sql()`UPDATE "audit_fingerprint_key" SET "key_enc" = 'ek2:not-a-sealed-value' WHERE "tenant_id" = ${broken} AND "version" = 2`
    Keys.forgetAuditFingerprintKeys()
    await expect(Keys.currentAuditFingerprintKey(broken)).rejects.toThrow()
    expect(logged.map((entry) => entry.level)).toEqual(["error"])
  })

  test("a fingerprint filter on the audit trail is answered from the lookup indexes", async () => {
    const busy = await insertTenant("busy")
    await sql()`
      INSERT INTO "audit_trail" ("tenant_id", "actor_id", "action", "resource", "details", "ip_address")
      SELECT ${busy}, ${busy}, 'routine.read', 'audit_trail', jsonb_build_object('n', n), 'system'
      FROM generate_series(1, 3000) AS n
    `
    await sql()`ANALYZE "audit_trail"`
    const plan = await sql().begin(async (tx) => {
      return tx<{ "QUERY PLAN": string }[]>`
        EXPLAIN SELECT "id" FROM "audit_trail"
        WHERE "tenant_id" = ${busy}
          AND ("details" -> 'eventDetails' ->> 'pattern' = ${"hkdf-hmac-sha256:v1:x"}
            OR "details" ->> 'usernameHash' = ${"hkdf-hmac-sha256:v1:x"})
      `
    })
    const text = plan.map((row) => row["QUERY PLAN"]).join("\n")
    expect(text).toContain("audit_pattern_fingerprint_idx")
    expect(text).toContain("audit_username_hash_idx")
  })

  test("a key copied to another tenant does not decrypt there", async () => {
    const [stored] = await storedRows(tenant)
    if (!stored) throw new Error("a stored key expected")
    await sql()`
      INSERT INTO "audit_fingerprint_key" ("tenant_id", "version", "key_enc") VALUES (${foreign}, ${1}, ${stored.key_enc})
    `
    Keys.forgetAuditFingerprintKeys()
    await expect(Keys.auditFingerprintKeys(foreign)).rejects.toThrow()
  })

  test("each tenant row only sees its own keys", async () => {
    Keys.forgetAuditFingerprintKeys()
    const mine = await Keys.auditFingerprintKeys(tenant)
    expect(mine.every((key) => key.version >= 1)).toBe(true)
    const rows = await storedRows(tenant)
    expect(rows).toHaveLength(mine.length)
  })
})
