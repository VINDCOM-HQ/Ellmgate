import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"

const available = await scratchPostgresAvailable()
if (!available) console.warn("[gateway device postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

type FeedV2 = typeof import("./revocation-feed-v2")
type Refusals = typeof import("./gateway-device-refusals")

let scratch: ScratchDatabase | undefined
let feed: FeedV2
let refusals: Refusals

function b64(seed: string): string {
  return Buffer.from(seed.padEnd(32, "k").slice(0, 32)).toString("base64url")
}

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

async function insertUser(tenantId: string): Promise<string> {
  const id = randomUUID()
  await sql()`
    INSERT INTO "user" ("id", "tenant_id", "entra_object_id", "idp_user_id", "email", "display_name")
    VALUES (${id}, ${tenantId}, ${id}, ${id}, ${`${id}@example.test`}, 'User')
  `
  return id
}

async function insertActivation(tenantId: string): Promise<string> {
  const token = randomUUID()
  await sql()`
    INSERT INTO "enrollment_token" (
      "id", "tenant_id", "token_class", "enrollment_key_enc", "label", "max_activations", "hourly_cap", "expires_at",
      "created_by"
    ) VALUES (${token}, ${tenantId}, 'bulk', 'ek2:test', 'pg-suite', 1000, 1000, ${new Date(Date.now() + 86_400_000)}, ${randomUUID()})
  `
  const id = randomUUID()
  await sql()`
    INSERT INTO "enrollment_activation" (
      "id", "tenant_id", "token_id", "status", "device_key_pub", "device_key_thumbprint"
    ) VALUES (${id}, ${tenantId}, ${token}, 'active', ${b64(`p-${id}`)}, ${b64(`t-${id}`)})
  `
  return id
}

async function insertOwnedKey(tenantId: string, activation: string, userId: string): Promise<string> {
  const id = randomUUID()
  await sql()`
    INSERT INTO "enrollment_user_key" (
      "id", "tenant_id", "activation_id", "user_id", "os_account", "key_pub", "key_thumbprint", "binding"
    ) VALUES (
      ${id}, ${tenantId}, ${activation}, ${userId}, ${b64(`os-${id}`)}, ${b64(`op-${id}`)}, ${b64(`ot-${id}`)}, 'asserted'
    )
  `
  return id
}

async function insertClosedKey(tenantId: string, activation: string, closedAt: Date): Promise<string> {
  const id = randomUUID()
  await sql()`
    INSERT INTO "enrollment_user_key" (
      "id", "tenant_id", "activation_id", "os_account", "key_pub", "key_thumbprint", "binding", "status", "closed_at"
    ) VALUES (
      ${id}, ${tenantId}, ${activation}, ${b64("os-since")}, ${b64(`sp-${id}`)}, ${b64(`st-${id}`)}, 'asserted', 'revoked',
      ${closedAt}
    )
  `
  return id
}

describe.skipIf(!available)("gateway device enforcement support (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("gateway_device"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    feed = await import("./revocation-feed-v2")
    refusals = await import("./gateway-device-refusals")
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("a since page starts at the requested instant, skips foreign rows and hands out a resumable cursor", async () => {
    const tenant = await insertTenant("since")
    const foreign = await insertTenant("since-foreign-control")
    const activation = await insertActivation(tenant)
    const foreignActivation = await insertActivation(foreign)
    const now = Date.now()
    await insertClosedKey(tenant, activation, new Date(now - 3 * 3_600_000))
    const recent = await insertClosedKey(tenant, activation, new Date(now - 30 * 60_000))
    const newest = await insertClosedKey(tenant, activation, new Date(now - 60_000))
    await insertClosedKey(foreign, foreignActivation, new Date(now - 60_000))
    const since = new Date(now - 2 * 3_600_000)
    const page = await feed.listRevocationsV2({ tenantId: tenant, after: null, since, limit: 1 })
    const ids = page.entries.map((entry) => (entry.kind === "user_key" ? entry.userKeyId : entry.enrollmentId))
    expect(ids).toEqual([recent])
    expect(page.last?.streams.user_key?.fresh.id).toBe(recent)
    const next = await feed.listRevocationsV2({ tenantId: tenant, after: page.last, limit: 1000 })
    const nextIds = next.entries.map((entry) => (entry.kind === "user_key" ? entry.userKeyId : entry.enrollmentId))
    expect(nextIds).toContain(newest)
    expect(nextIds.every((id) => id === recent || id === newest)).toBe(true)
  })

  test("migration 0225 adds an optional WebUI client id to the identity provider and rolls back cleanly", async () => {
    const column = async () =>
      sql()`
        SELECT data_type, is_nullable FROM information_schema.columns
        WHERE table_name = 'identity_provider' AND column_name = 'webui_client_id'
      `
    expect(await column()).toEqual([{ data_type: "text", is_nullable: "YES" }])
    const migrations = join(import.meta.dir, "../../../../migrations")
    await sql().unsafe(
      readFileSync(join(migrations, "rollback/0225_identity_provider_webui_client_id.down.sql"), "utf8"),
    )
    expect(await column()).toEqual([])
    const recorded =
      await sql()`SELECT count(*)::int AS n FROM "__migrations" WHERE "name" = '0225_identity_provider_webui_client_id'`
    expect(recorded[0]?.n).toBe(0)
    await sql().unsafe(readFileSync(join(migrations, "0225_identity_provider_webui_client_id.sql"), "utf8"))
    expect(await column()).toHaveLength(1)
  })

  test("gateway device refusals are audited only for users of the deployment tenant", async () => {
    const tenant = await insertTenant("refusals")
    const foreign = await insertTenant("refusals-foreign-control")
    const user = await insertUser(tenant)
    const outsider = await insertUser(foreign)
    const activation = await insertActivation(tenant)
    const event = {
      reason: "revoked" as const,
      enrollmentId: activation,
      userKeyId: await insertOwnedKey(tenant, activation, user),
      occurredAt: new Date().toISOString(),
      outcome: "refused" as const,
      count: 1,
    }
    const accepted = await refusals.recordGatewayDeviceRefusals(tenant, [
      { ...event, userId: user },
      { ...event, userId: outsider },
      { ...event, userId: randomUUID() },
    ])
    expect(accepted).toBe(1)
    const rows = await sql()`
      SELECT "tenant_id", "resource_id", "details" FROM "audit_trail" WHERE "action" = 'gateway_device_refused'
        AND "tenant_id" IN (${tenant}, ${foreign})
    `
    expect(rows).toHaveLength(1)
    expect(rows[0]?.tenant_id).toBe(tenant)
    expect(rows[0]?.resource_id).toBe(user)
    expect(rows[0]?.details).toMatchObject({ source: "gateway", reason: "revoked", enrollmentId: event.enrollmentId })
  })

  test("a refusal keeps its device link only when the key belongs to that user on that device", async () => {
    const tenant = await insertTenant("refusal-links")
    const alice = await insertUser(tenant)
    const bob = await insertUser(tenant)
    const activation = await insertActivation(tenant)
    const aliceKey = await insertOwnedKey(tenant, activation, alice)
    const now = new Date().toISOString()
    const accepted = await refusals.recordGatewayDeviceRefusals(tenant, [
      {
        userId: alice,
        reason: "replayed",
        enrollmentId: activation,
        userKeyId: aliceKey,
        occurredAt: now,
        outcome: "refused",
        count: 1,
      },
      {
        userId: bob,
        reason: "replayed",
        enrollmentId: activation,
        userKeyId: aliceKey,
        occurredAt: now,
        outcome: "refused",
        count: 1,
      },
      {
        userId: alice,
        reason: "replayed",
        enrollmentId: randomUUID(),
        userKeyId: aliceKey,
        occurredAt: now,
        outcome: "refused",
        count: 1,
      },
      {
        userId: alice,
        reason: "replayed",
        enrollmentId: activation,
        userKeyId: randomUUID(),
        occurredAt: now,
        outcome: "refused",
        count: 1,
      },
      {
        userId: alice,
        reason: "replayed",
        enrollmentId: activation,
        userKeyId: aliceKey,
        occurredAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
        outcome: "refused",
        count: 1,
      },
    ])
    expect(accepted).toBe(4)
    const rows = await sql()`
      SELECT "resource_id", "details" FROM "audit_trail"
      WHERE "action" = 'gateway_device_refused' AND "tenant_id" = ${tenant}
    `
    const links = rows.map((row) => [row.resource_id, row.details.enrollmentId, row.details.userKeyId])
    expect(links).toContainEqual([alice, activation, aliceKey])
    expect(links.filter(([, enrollment]) => enrollment === null)).toHaveLength(3)
    expect(links.filter(([user, enrollment]) => user === bob && enrollment !== null)).toHaveLength(0)
  })
})
