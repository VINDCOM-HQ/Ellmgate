import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import { CredentialVersion } from "@vindcom/platform-core/auth/credential-version"
import { startTestClock } from "@vindcom/admin-console-core/clock.test-support"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"

const available = await scratchPostgresAvailable()
if (!available) console.warn("[credential feed postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

type FeedV2 = typeof import("./revocation-feed-v2")
type Entry = Awaited<ReturnType<FeedV2["listRevocationsV2"]>>["entries"][number]

let scratch: ScratchDatabase | undefined
let feed: FeedV2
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

async function insertUser(tenantId: string): Promise<string> {
  const id = randomUUID()
  await sql()`
    INSERT INTO "user" ("id", "tenant_id", "entra_object_id", "idp_user_id", "email", "display_name")
    VALUES (${id}, ${tenantId}, ${id}, ${id}, ${`${id}@example.test`}, 'User')
  `
  return id
}

async function consoleBump(userId: string): Promise<void> {
  const [{ db }, { userTable }, { CredentialStateStore }, { eq }] = await Promise.all([
    import("#db"),
    import("#schema"),
    import("#lib/server/credential-state-store.ts"),
    import("drizzle-orm"),
  ])
  await db().update(userTable).set(CredentialStateStore.bump()).where(eq(userTable.id, userId))
}

const MOVED_CLOCK_MS = 8 * 24 * 3600 * 1000
const GATEWAY_SINCE_WINDOW_MS = 25 * 3600 * 1000

async function bump(userId: string, tokensValidAfter: string | null): Promise<void> {
  await sql()`
    UPDATE "user"
    SET "credential_version" = "credential_version" + 1, "tokens_valid_after" = ${tokensValidAfter}::text::timestamptz
    WHERE "id" = ${userId}
  `
}

function credentialEntries(entries: readonly Entry[], userId: string) {
  return entries.flatMap((entry) => (entry.kind === "user_credentials" && entry.userId === userId ? [entry] : []))
}

type Cursor = Parameters<FeedV2["listRevocationsV2"]>[0]["after"]

async function insertOffboarded(occurredAt: Date): Promise<string> {
  const userId = randomUUID()
  await sql()`
    INSERT INTO "bot_revocation_event" ("tenant_id", "kind", "user_id", "occurred_at")
    VALUES (${tenant}, 'user_offboarded', ${userId}, ${occurredAt})
  `
  return userId
}

function offboardedEntries(entries: readonly Entry[], userId: string) {
  return entries.flatMap((entry) => (entry.kind === "user_offboarded" && entry.userId === userId ? [entry] : []))
}

async function resetFeed(): Promise<void> {
  await sql()`DELETE FROM "bot_revocation_event" WHERE "tenant_id" = ${tenant}`
  await sql()`DELETE FROM "user_credential_event" WHERE "tenant_id" = ${tenant}`
}

async function drain(
  from: Cursor,
  limit = 1000,
): Promise<{ readonly seen: Entry[]; readonly cursor: Cursor; readonly pages: number }> {
  const pages: Entry[][] = []
  let cursor = from
  for (let index = 0; index < 200; index += 1) {
    const page = await feed.listRevocationsV2({ tenantId: tenant, after: cursor, limit, includeBot: true })
    pages.push(page.entries)
    if (!page.last) break
    cursor = page.last
  }
  const seen = pages.flat()
  const unique = [...new Map(seen.map((entry) => [JSON.stringify(entry), entry])).values()]
  return { seen: unique, cursor, pages: pages.length }
}

async function everything(): Promise<Entry[]> {
  return (await feed.listRevocationsV2({ tenantId: tenant, after: null, limit: 1000 })).entries
}

describe.skipIf(!available)("credential version feed entries (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("credential_feed"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    feed = await import("./revocation-feed-v2")
    tenant = await insertTenant("deployment", true)
    foreign = await insertTenant("foreign-control", false)
  }, 240_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("a credential version bump is published once in the shared entry shape with a whole-second epoch", async () => {
    const user = await insertUser(tenant)
    await bump(user, "2027-01-15T07:00:00.412Z")
    const [entry, ...rest] = credentialEntries(await everything(), user)
    expect(rest).toEqual([])
    expect(CredentialVersion.FeedEntry.parse(entry)).toEqual({
      kind: "user_credentials",
      userId: user,
      credentialVersion: 1,
      tokensValidAfter: "2027-01-15T07:00:01Z",
      revokedAt: expect.any(String),
    })
  })

  test("a bump without an IdP epoch publishes a null epoch and each bump is its own entry", async () => {
    const user = await insertUser(tenant)
    await bump(user, null)
    await bump(user, "2027-01-15T07:00:05Z")
    const entries = credentialEntries(await everything(), user).toSorted(
      (left, right) => left.credentialVersion - right.credentialVersion,
    )
    expect(entries.map((entry) => [entry.credentialVersion, entry.tokensValidAfter])).toEqual([
      [1, null],
      [2, "2027-01-15T07:00:05Z"],
    ])
  })

  test("updates that do not raise the credential version publish nothing", async () => {
    const user = await insertUser(tenant)
    await sql()`UPDATE "user" SET "display_name" = 'Renamed', "tokens_valid_after" = now() WHERE "id" = ${user}`
    expect(credentialEntries(await everything(), user)).toEqual([])
  })

  test("credential entries are served to every gateway without a capability token", async () => {
    const user = await insertUser(tenant)
    await bump(user, null)
    expect(credentialEntries(await everything(), user)).toHaveLength(1)
  })

  test("a foreign-tenant negative control bumps without error and is never published", async () => {
    const user = await insertUser(foreign)
    await bump(user, null)
    const [row] = await sql()`SELECT "credential_version" FROM "user" WHERE "id" = ${user}`
    expect(Number(row?.credential_version)).toBe(1)
    expect(credentialEntries(await everything(), user)).toEqual([])
    const foreignPage = await feed.listRevocationsV2({
      tenantId: foreign,
      after: null,
      limit: 1000,
    })
    expect(foreignPage.entries.some((entry) => entry.kind === "user_credentials")).toBe(false)
  })

  test("credential entries page in (revokedAt, kind, id) order and resume exactly after the cursor", async () => {
    const users = [await insertUser(tenant), await insertUser(tenant), await insertUser(tenant)]
    for (const user of users) await bump(user, null)
    const unpaged = await everything()
    const seen: Entry[] = []
    let cursor: Parameters<FeedV2["listRevocationsV2"]>[0]["after"] = null
    for (let index = 0; index < 200; index += 1) {
      const page = await feed.listRevocationsV2({ tenantId: tenant, after: cursor, limit: 2 })
      seen.push(...page.entries)
      if (!page.last) break
      cursor = page.last
    }
    const key = (entry: Entry) => JSON.stringify(entry)
    expect([...new Set(seen.map(key))].sort()).toEqual([...new Set(unpaged.map(key))].sort())
    for (const user of users) expect(credentialEntries(unpaged, user)).toHaveLength(1)
  })

  test("a credential event stamped behind the console clock is delivered after the cursor passed console-clock entries", async () => {
    await resetFeed()
    const offboarded = await insertOffboarded(new Date(Date.now() + 2 * 3600 * 1000))
    const first = await drain(null)
    expect(offboardedEntries(first.seen, offboarded)).toHaveLength(1)
    const user = await insertUser(tenant)
    await bump(user, null)
    const next = await drain(first.cursor)
    expect(credentialEntries(next.seen, user)).toHaveLength(1)
  })

  test("a console-clock entry stamped behind the database clock is delivered after the cursor passed credential events", async () => {
    await resetFeed()
    const user = await insertUser(tenant)
    await bump(user, null)
    const first = await drain(null)
    expect(credentialEntries(first.seen, user)).toHaveLength(1)
    const offboarded = await insertOffboarded(new Date(Date.now() - 2 * 3600 * 1000))
    const next = await drain(first.cursor)
    expect(offboardedEntries(next.seen, offboarded)).toHaveLength(1)
    const later = await insertUser(tenant)
    await bump(later, null)
    const after = await drain(next.cursor)
    expect(credentialEntries(after.seen, later)).toHaveLength(1)
  })

  test("pages of one deliver every skewed entry, whichever clock runs ahead", async () => {
    await resetFeed()
    const start = await drain(null)
    const offboarded = [
      await insertOffboarded(new Date(Date.now() + 4 * 3600 * 1000)),
      await insertOffboarded(new Date(Date.now() - 3 * 3600 * 1000)),
    ]
    const users = [await insertUser(tenant), await insertUser(tenant), await insertUser(tenant)]
    for (const user of users) await bump(user, null)
    const paged = await drain(start.cursor, 1)
    for (const user of users) expect(credentialEntries(paged.seen, user)).toHaveLength(1)
    for (const userId of offboarded) expect(offboardedEntries(paged.seen, userId)).toHaveLength(1)
  })

  test("entries stamped with microsecond precision page past each other instead of repeating forever", async () => {
    await resetFeed()
    const users = await Promise.all(Array.from({ length: 5 }, () => insertUser(tenant)))
    for (const user of users) await bump(user, null)
    await sql()`UPDATE "user_credential_event" SET "occurred_at" = now() WHERE "tenant_id" = ${tenant}`
    const paged = await drain(null, 2)
    for (const user of users) expect(credentialEntries(paged.seen, user)).toHaveLength(1)
    expect(paged.pages).toBeLessThan(10)
  })

  test("a burst larger than the page is delivered across pages and a late commit behind it is still picked up", async () => {
    await resetFeed()
    const user = await insertUser(tenant)
    const base = new Date(Date.now() - 116_000).toISOString()
    await sql()`
      INSERT INTO "user_credential_event" ("tenant_id", "user_id", "credential_version", "occurred_at")
      SELECT ${tenant}, ${user}, g, ${base}::timestamptz + make_interval(secs => g * 2 / 1000.0)
      FROM generate_series(1, 150) AS g
    `
    const burst = await drain(null, 50)
    expect(burst.seen.filter((entry) => entry.kind === "user_credentials")).toHaveLength(150)
    expect(burst.pages).toBeGreaterThan(3)
    const [late] = await sql()`
      INSERT INTO "user_credential_event" ("tenant_id", "user_id", "credential_version", "occurred_at")
      VALUES (${tenant}, ${user}, 999, ${base}::timestamptz + interval '151 milliseconds')
      RETURNING "id"
    `
    expect(late).toBeDefined()
    const unsettled = await drain(burst.cursor, 50)
    const settleAt = Date.parse(base) + 120_000 + 2 * 150 + 1_000
    await Bun.sleep(Math.max(0, settleAt - Date.now()))
    const settled = await drain(unsettled.cursor, 50)
    const delivered = [...unsettled.seen, ...settled.seen].filter(
      (entry) => entry.kind === "user_credentials" && entry.credentialVersion === 999,
    )
    expect(delivered.length).toBeGreaterThanOrEqual(1)
    const quiet = await feed.listRevocationsV2({ tenantId: tenant, after: settled.cursor, limit: 50, includeBot: true })
    expect(quiet.last).toBeNull()
  }, 60_000)

  test("a since position skips credential changes from before it", async () => {
    const user = await insertUser(tenant)
    await bump(user, null)
    await sql()`UPDATE "user_credential_event" SET "occurred_at" = now() - interval '3 hours' WHERE "user_id" = ${user}`
    const since = new Date(Date.now() - 2 * 3600 * 1000)
    const page = await feed.listRevocationsV2({
      tenantId: tenant,
      after: null,
      since,
      limit: 1000,
    })
    expect(credentialEntries(page.entries, user)).toEqual([])
  })

  test("retention purges credential events older than the since window plus the overlap, in bounded batches", async () => {
    const retention = await import("./retention")
    const old = [await insertUser(tenant), await insertUser(tenant), await insertUser(tenant)]
    const recent = await insertUser(tenant)
    for (const user of [...old, recent]) await bump(user, null)
    const oldest = retention.CREDENTIAL_EVENT_RETENTION_SECONDS + 60
    const inside = retention.CREDENTIAL_EVENT_RETENTION_SECONDS - 600
    for (const user of old) {
      await sql()`UPDATE "user_credential_event" SET "occurred_at" = now() - make_interval(secs => ${oldest}) WHERE "user_id" = ${user}`
    }
    await sql()`UPDATE "user_credential_event" SET "occurred_at" = now() - make_interval(secs => ${inside}) WHERE "user_id" = ${recent}`
    expect(retention.CREDENTIAL_EVENT_RETENTION_SECONDS).toBe(feed.MAX_SINCE_AGE_SECONDS + feed.FEED_OVERLAP_SECONDS)
    expect(await retention.purgeExpiredCredentialEventsBatch(2)).toBe(2)
    expect(await retention.purgeExpiredCredentialEventsBatch(2)).toBe(1)
    expect(await retention.purgeExpiredCredentialEventsBatch(2)).toBe(0)
    const left =
      await sql()`SELECT "user_id" FROM "user_credential_event" WHERE "user_id" IN ${sql()([...old, recent])}`
    expect(left.map((row) => String(row.user_id))).toEqual([recent])
  })

  test("a bump on a moved console clock reaches a gateway that polls with a since on that clock", async () => {
    await resetFeed()
    const clock = startTestClock()
    try {
      clock.setOffset(MOVED_CLOCK_MS)
      const user = await insertUser(tenant)
      await consoleBump(user)
      const since = new Date(Date.now() + MOVED_CLOCK_MS - GATEWAY_SINCE_WINDOW_MS)
      const page = await feed.listRevocationsV2({ tenantId: tenant, after: null, since, limit: 1000 })
      expect(credentialEntries(page.entries, user)).toHaveLength(1)
    } finally {
      clock.restore()
    }
  })

  test("two bumps in the same second on a moved console clock both reach a gateway polling on that clock", async () => {
    await resetFeed()
    const clock = startTestClock()
    try {
      clock.setOffset(MOVED_CLOCK_MS)
      const user = await insertUser(tenant)
      await consoleBump(user)
      await consoleBump(user)
      const since = new Date(Date.now() + MOVED_CLOCK_MS - GATEWAY_SINCE_WINDOW_MS)
      const page = await feed.listRevocationsV2({ tenantId: tenant, after: null, since, limit: 1000 })
      const entries = credentialEntries(page.entries, user)
      expect(entries.map((entry) => entry.credentialVersion)).toEqual([1, 2])
      const [first, second] = entries
      expect(Date.parse(second?.tokensValidAfter ?? "")).toBeGreaterThan(Date.parse(first?.tokensValidAfter ?? ""))
      expect(second?.revokedAt).toBe(new Date(Date.parse(second?.tokensValidAfter ?? "")).toISOString())
    } finally {
      clock.restore()
    }
  })

  test("retention on a moved console clock keeps the credential event of a bump on that clock", async () => {
    await resetFeed()
    const retention = await import("./retention")
    const clock = startTestClock()
    try {
      clock.setOffset(MOVED_CLOCK_MS)
      const user = await insertUser(tenant)
      await consoleBump(user)
      expect(await retention.purgeExpiredCredentialEventsBatch(1000)).toBe(0)
      expect(credentialEntries(await everything(), user)).toHaveLength(1)
    } finally {
      clock.restore()
    }
  })

  test("a credential entry from a bump on a moved console clock settles on that clock and is not replayed for good", async () => {
    await resetFeed()
    const clock = startTestClock()
    try {
      clock.setOffset(MOVED_CLOCK_MS)
      const user = await insertUser(tenant)
      await consoleBump(user)
      const first = await drain(null)
      expect(credentialEntries(first.seen, user)).toHaveLength(1)
      clock.setOffset(MOVED_CLOCK_MS + (feed.FEED_OVERLAP_SECONDS + 5) * 1000)
      const settled = await drain(first.cursor)
      const quiet = await feed.listRevocationsV2({
        tenantId: tenant,
        after: settled.cursor,
        limit: 50,
        includeBot: true,
      })
      expect(quiet.entries).toEqual([])
      expect(quiet.last).toBeNull()
    } finally {
      clock.restore()
    }
  })
})
