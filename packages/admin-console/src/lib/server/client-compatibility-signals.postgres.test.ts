import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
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
  console.warn("[compatibility signals postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

let scratch: ScratchDatabase | undefined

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
    INSERT INTO "user" ("id", "tenant_id", "email", "display_name", "entra_object_id", "idp_user_id")
    VALUES (${id}, ${tenantId}, ${`${id}@corp.example`}, 'Member', ${id}, ${id})
  `
  return id
}

async function countFor(tenantId: string, userId: string | null): Promise<number> {
  const [row] = await sql()<{ count: number }[]>`
    SELECT count(*)::int AS "count" FROM "client_compatibility_signal"
    WHERE "tenant_id" = ${tenantId} AND "user_id" IS NOT DISTINCT FROM ${userId}
  `
  return row?.count ?? 0
}

describe.skipIf(!available)("client compatibility signals (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("compat_signals"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("caps the rows one account can hold and keeps the newest, without touching another account", async () => {
    const signals = await import("./client-compatibility-signals")
    const tenant = await insertTenant("signals")
    const flooding = await insertUser(tenant)
    const other = await insertUser(tenant)
    const request = new Request("http://localhost/x", { headers: { "x-ellmgate-client": "tui/1.3.0" } })
    await signals.recordCompatibilitySignal(signals.signalContext(request, tenant, other), {
      source: "audit_batch",
      deviceKey: signals.auditDeviceKey(other, "device-kept"),
      agentType: "tui",
      reason: "audit_content_unknown",
    })
    const total = signals.MAX_SIGNALS_PER_USER + 5
    for (let index = 0; index < total; index += 1) {
      await signals.recordCompatibilitySignal(signals.signalContext(request, tenant, flooding), {
        source: "audit_batch",
        deviceKey: signals.auditDeviceKey(flooding, `device-${index}`),
        agentType: "tui",
        reason: "audit_content_unknown",
      })
    }
    expect(await countFor(tenant, flooding)).toBe(signals.MAX_SIGNALS_PER_USER)
    expect(await countFor(tenant, other)).toBe(1)
    const newest = signals.auditDeviceKey(flooding, `device-${total - 1}`)
    const [kept] = await sql()<{ count: number }[]>`
      SELECT count(*)::int AS "count" FROM "client_compatibility_signal" WHERE "device_key" = ${newest}
    `
    expect(kept?.count).toBe(1)
  })

  test("caps signals without an account as one group", async () => {
    const signals = await import("./client-compatibility-signals")
    const tenant = await insertTenant("signals-anon")
    const request = new Request("http://localhost/x")
    for (let index = 0; index < signals.MAX_SIGNALS_PER_USER + 3; index += 1) {
      await signals.recordCompatibilitySignal(signals.signalContext(request, tenant, null), {
        source: "config_request",
        deviceKey: signals.configDeviceKey(null, null, `host-${index}`),
        agentType: null,
        reason: "config_contract_newer",
      })
    }
    expect(await countFor(tenant, null)).toBe(signals.MAX_SIGNALS_PER_USER)
  })

  test("prunes the tenant's signals older than the window when a signal is written", async () => {
    const signals = await import("./client-compatibility-signals")
    const tenant = await insertTenant("signals-stale")
    const user = await insertUser(tenant)
    await sql()`
      INSERT INTO "client_compatibility_signal" ("tenant_id", "source", "device_key", "user_id", "reason", "first_seen_at", "last_seen_at")
      VALUES (${tenant}, 'config_request', 'cfg-stale', ${user}, 'config_contract_newer',
        now() - make_interval(days => ${signals.SIGNAL_WINDOW_DAYS + 1}), now() - make_interval(days => ${signals.SIGNAL_WINDOW_DAYS + 1}))
    `
    const request = new Request("http://localhost/x")
    await signals.recordCompatibilitySignal(signals.signalContext(request, tenant, null), {
      source: "config_request",
      deviceKey: "cfg-fresh",
      agentType: null,
      reason: "config_contract_newer",
    })
    const keys = await sql()<{ device_key: string }[]>`
      SELECT "device_key" FROM "client_compatibility_signal" WHERE "tenant_id" = ${tenant} ORDER BY "device_key"
    `
    expect(keys.map((row) => row.device_key)).toEqual(["cfg-fresh"])
  })
})
