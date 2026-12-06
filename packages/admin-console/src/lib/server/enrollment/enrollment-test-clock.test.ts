import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { randomUUID } from "node:crypto"
import type { SQL } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { startTestClock, type TestClockHarness } from "@vindcom/admin-console-core/clock.test-support"

const dialect = new PgDialect()
const executed: SQL[] = []
const keyFilters: SQL[] = []
const DORMANT_DAYS = 30
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/

const tenantRows = [{ id: "11111111-1111-4111-8111-111111111111", dormantDays: DORMANT_DAYS }]

function selectFrom() {
  return {
    then: (resolve: (rows: typeof tenantRows) => unknown) => resolve(tenantRows),
    where: (filter: SQL) => {
      keyFilters.push(filter)
      return { orderBy: () => ({ limit: async () => [] }) }
    },
  }
}

mock.module("#db", () => ({
  db: () => ({
    execute: async (query: SQL) => {
      executed.push(query)
      return []
    },
    select: () => ({ from: selectFrom }),
  }),
  withTenantDbTransaction: async () => [],
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => undefined, error: () => undefined, warn: () => undefined, debug: () => undefined },
}))

const { enroll } = await import("./enroll-service")
const { enrollDeps } = await import("./enroll-deps")
const { attestDeps } = await import("./attestation-deps")
const { registerDeps } = await import("./user-key-deps")
const { deviceProofDeps } = await import("./activation-store")
const { userKeyProofDeps } = await import("./user-key-store")
const { clearExpiredActivationAddressesBatch, purgeClosedActivationsBatch, purgeExpiredCredentialEventsBatch } =
  await import("./retention")
const { purgeStaleGatewayHeartbeatsBatch } = await import("./gateway-device-heartbeat")
const { expireDormantUserKeysBatch } = await import("./user-key-retention")

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const CONSOLE = "https://console.example.com"
const TOKEN_ID = randomUUID()

let clock: TestClockHarness

beforeEach(() => {
  clock = startTestClock()
  executed.length = 0
  keyFilters.length = 0
})

afterEach(() => {
  clock.restore()
})

async function enrolRequest() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair
  const deviceKeyPub = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("base64url")
  const key = await EnrollmentProtocol.deriveEnrollmentKey(EnrollmentProtocol.generateSecret())
  const nonce = EnrollmentProtocol.newNonce()
  const clientProof = await EnrollmentProtocol.computeClientProof(key, { consoleUrl: CONSOLE, nonce, deviceKeyPub })
  return { v: 1 as const, tokenId: TOKEN_ID, consoleUrl: CONSOLE, nonce, deviceKeyPub, clientProof }
}

function cutoffParam(query: SQL): number {
  const iso = dialect.sqlToQuery(query).params.find((param) => typeof param === "string" && ISO_INSTANT.test(param))
  if (typeof iso !== "string") throw new Error("the query carries no clock parameter")
  return Date.parse(iso)
}

describe("enrolment under the test clock", () => {
  test("an enrolment token is refused as expired once the clock passes its expiry", async () => {
    const tokenRecord = {
      id: TOKEN_ID,
      tenantId: "11111111-1111-4111-8111-111111111111",
      tokenClass: "bulk" as const,
      enrollmentKeyEnc: "ek2:sealed",
      revoked: false,
      expiresAt: new Date(Date.now() + 2 * HOUR_MS),
      maxActivations: 10,
      activationCount: 0,
      makRequirement: "optional" as const,
    }
    const deps = {
      ...enrollDeps(),
      canonicalConsoleUrl: () => CONSOLE,
      findToken: async () => tokenRecord,
      openKey: async () => {
        throw new Error("the key should not be opened for this check")
      },
    }
    clock.setOffset(3 * HOUR_MS)
    const outcome = await enroll(deps, await enrolRequest(), { clientAddress: "203.0.113.9" })
    expect(outcome).toMatchObject({ ok: false, reason: "expired" })
  })

  test("every enrolment dependency set reads the console clock", () => {
    clock.setOffset(5 * DAY_MS)
    const floor = Date.now() + 5 * DAY_MS
    const readings = [
      enrollDeps().now(),
      attestDeps().now(),
      registerDeps().now(),
      deviceProofDeps().now(),
      userKeyProofDeps({ tenantId: "t", subject: null, clientAddress: "203.0.113.9" }).now(),
    ]
    for (const reading of readings) expect(reading.getTime()).toBeGreaterThanOrEqual(floor)
  })

  test("retention cut-offs move with the clock instead of the database clock", async () => {
    clock.setOffset(30 * DAY_MS)
    const floor = Date.now() + 30 * DAY_MS
    await clearExpiredActivationAddressesBatch(5)
    await purgeClosedActivationsBatch(5)
    await purgeExpiredCredentialEventsBatch(5)
    await purgeStaleGatewayHeartbeatsBatch(5)
    expect(executed).toHaveLength(4)
    for (const query of executed) {
      expect(dialect.sqlToQuery(query).sql).not.toContain("now()")
      expect(cutoffParam(query)).toBeGreaterThanOrEqual(floor)
    }
  })

  test("a user key becomes dormant once the clock passes the tenant's dormant days", async () => {
    clock.setOffset(100 * DAY_MS)
    const floor = Date.now() + (100 - DORMANT_DAYS) * DAY_MS
    expect(await expireDormantUserKeysBatch(10)).toBe(0)
    expect(keyFilters).toHaveLength(1)
    expect(cutoffParam(keyFilters[0] as SQL)).toBeGreaterThanOrEqual(floor)
  })
})
