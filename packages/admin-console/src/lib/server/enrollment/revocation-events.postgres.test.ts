import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes, randomUUID } from "node:crypto"
import { sql as drizzleSql } from "drizzle-orm"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"
import { MIGRATION_CHAIN_TIMEOUT_MS, SCRATCH_TEARDOWN_TIMEOUT_MS } from "#lib/server/pg-test-timeouts.test-fixture.ts"

process.env.ENCRYPTION_KEY ??= randomBytes(32).toString("hex")
process.env.ADMIN_CONSOLE_URL ??= "http://localhost:5173"
process.env.GATEWAY_URL ??= "https://gateway.example.invalid"

const available = await scratchPostgresAvailable()
if (!available) console.warn("[revocation-events.postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

const BOT_HOST = "9b1c2d3e-4f5a-4b6c-8d7e-0f1a2b3c4d5e"
const REPLICA = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d"
const THUMBPRINT = "R".repeat(43)

let scratch: ScratchDatabase | undefined
let events: typeof import("./revocation-events")
let tenant = ""
let foreign = ""

function sql() {
  if (!scratch) throw new Error("scratch database missing")
  return scratch.sql
}

async function insertTenant(label: string, deployment: boolean): Promise<string> {
  const id = randomUUID()
  await sql()`
    INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "is_deployment_tenant", "audit_signing_key_enc")
    VALUES (${id}, ${label}, ${`${label}-${id}`}, ${id}, ${id}, ${deployment}, ${await testAuditSigningKeyEnc()})
  `
  return id
}

describe.skipIf(!available)("Community revocation events (real Postgres, Community chain only)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("revocation_events"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    events = await import("./revocation-events")
    tenant = await insertTenant("deployment", true)
    foreign = await insertTenant("foreign-control", false)
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    await scratch?.drop()
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test("the Community chain alone creates the event table and none of the bot host tables", async () => {
    const rows = await sql()`
      SELECT relname FROM pg_class
      WHERE relkind = 'r' AND relname IN ('bot_revocation_event', 'bot_host', 'bot_host_replica', 'bot_host_lease')
      ORDER BY relname
    `
    expect(rows.map((row) => String(row.relname))).toEqual(["bot_revocation_event"])
    const [security] = await sql()`
      SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'bot_revocation_event'
    `
    expect(security).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true })
  })

  test("records every revocation kind and reads each back as a feed entry", async () => {
    const userId = randomUUID()
    await events.recordBotRevocation(tenant, { kind: "bot_host", botHostId: BOT_HOST })
    await events.recordBotRevocation(tenant, {
      kind: "bot_replica",
      botHostId: BOT_HOST,
      replicaId: REPLICA,
      keyThumbprint: THUMBPRINT,
    })
    await events.recordBotRevocation(tenant, { kind: "bot_epoch", botHostId: BOT_HOST, epoch: 3 })
    await events.recordBotRevocation(tenant, { kind: "user_offboarded", userId })
    const rows = await events.botFeedRows({ tenantId: tenant, range: undefined, limit: 10, direction: "oldest" })
    const entries = rows.map(events.botFeedEntry)
    expect(entries.map((entry) => entry?.kind).sort()).toEqual([
      "bot_epoch",
      "bot_host",
      "bot_replica",
      "user_offboarded",
    ])
    expect(entries).toContainEqual(expect.objectContaining({ kind: "user_offboarded", userId }))
    expect(entries).toContainEqual(
      expect.objectContaining({ kind: "bot_replica", replicaId: REPLICA, keyThumbprint: THUMBPRINT }),
    )
  })

  test("the kind check refuses an event without the fields its kind needs", async () => {
    const refused = await sql()`
      INSERT INTO "bot_revocation_event" ("tenant_id", "kind") VALUES (${tenant}, 'bot_epoch')
    `.catch((error: { code?: string }) => error.code)
    expect(refused).toBe("23514")
  })

  test("pages newest first within a range and keeps the foreign tenant as a negative control", async () => {
    await events.recordBotRevocation(foreign, { kind: "user_offboarded", userId: randomUUID() })
    const newest = await events.botFeedRows({ tenantId: tenant, range: undefined, limit: 2, direction: "newest" })
    expect(newest).toHaveLength(2)
    expect(newest[0]!.occurredAt.getTime()).toBeGreaterThanOrEqual(newest[1]!.occurredAt.getTime())
    expect(newest.every((row) => row.tenantId === tenant)).toBe(true)
    const epochs = await events.botFeedRows({
      tenantId: tenant,
      range: drizzleSql`"kind" = 'bot_epoch'`,
      limit: 10,
      direction: "oldest",
    })
    expect(epochs.map((row) => row.epoch)).toEqual([3])
    const theirs = await events.botFeedRows({ tenantId: foreign, range: undefined, limit: 10, direction: "oldest" })
    expect(theirs).toHaveLength(1)
  })
})
