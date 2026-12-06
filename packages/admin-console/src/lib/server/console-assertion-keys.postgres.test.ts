import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { randomBytes } from "node:crypto"
import * as actualEnv from "#runtime-env"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "./scratch-postgres.test-fixture"
import { MIGRATION_CHAIN_TIMEOUT_MS, SCRATCH_TEARDOWN_TIMEOUT_MS } from "./pg-test-timeouts.test-fixture"
import { insertTenantAndUser } from "./data-key-rotation/families.test-fixture"

const ENCRYPTION_KEY = randomBytes(32).toString("hex")

mock.module("#runtime-env", () => ({
  ...actualEnv,
  env: () => ({ ENCRYPTION_KEY, ADMIN_CONSOLE_URL: "http://localhost:5173" }),
}))

const available = await scratchPostgresAvailable()
if (!available)
  console.warn("[console-assertion-keys.postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

type Keys = typeof import("./console-assertion-keys")
type LocalIssuer = typeof import("./local-issuer")

function decodePart(part: string | undefined): Record<string, unknown> {
  return JSON.parse(Buffer.from(part ?? "", "base64url").toString("utf8")) as Record<string, unknown>
}

async function verifiesWith(token: string, jwk: { n: string; e: string }): Promise<boolean> {
  const [header, payload, signature] = token.split(".")
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  )
  return crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    Buffer.from(signature ?? "", "base64url"),
    new TextEncoder().encode(`${header}.${payload}`),
  )
}

describe.skipIf(!available)("console assertion signing keys (real PostgreSQL)", () => {
  let scratch: ScratchDatabase | undefined
  let keys: Keys
  let localIssuer: LocalIssuer

  const sql = () => {
    if (!scratch) throw new Error("scratch database is not ready")
    return scratch.sql
  }

  async function rows(tenantId: string) {
    return sql()`
      SELECT "kid", "status", "private_key_enc" FROM "console_assertion_key"
      WHERE "tenant_id" = ${tenantId} ORDER BY "created_at"`
  }

  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("console_assertion_keys"), () => true)
    await scratch.migrate()
    const { initDbForScripts } = await import("#db")
    initDbForScripts(scratch.url)
    keys = await import("./console-assertion-keys")
    localIssuer = await import("./local-issuer")
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    await scratch?.drop()
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test("creates a sealed key on the first trust publication, signs with it and keeps it apart from the local issuer key", async () => {
    const { tenantId } = await insertTenantAndUser(sql(), "assertion-key")
    const { ConsoleAssertionKeys } = keys
    expect(await ConsoleAssertionKeys.hasActiveKey(tenantId)).toBe(false)
    expect(await ConsoleAssertionKeys.signingKey(tenantId)).toBeNull()

    const published = await ConsoleAssertionKeys.publish(tenantId)
    expect(published).toHaveLength(1)
    const [key] = published
    expect(key?.kid).toMatch(/^ca1-[A-Za-z0-9_-]{43}$/)
    expect(Object.keys(key ?? {}).sort()).toEqual(["alg", "e", "kid", "kty", "n", "use"])
    expect(await ConsoleAssertionKeys.hasActiveKey(tenantId)).toBe(true)
    expect(await ConsoleAssertionKeys.publish(tenantId)).toEqual(published)

    const [stored] = await rows(tenantId)
    expect(stored).toMatchObject({ kid: key?.kid, status: "active" })
    expect(String(stored?.private_key_enc).startsWith("ek2:")).toBe(true)
    expect(String(stored?.private_key_enc)).not.toContain("MII")

    const signing = await ConsoleAssertionKeys.signingKey(tenantId)
    expect(signing?.kid).toBe(key?.kid)
    const token = await ConsoleAssertionKeys.signJwt(signing!, { sub: "admin" }, "console-assertion+jwt")
    expect(decodePart(token.split(".")[0])).toEqual({ alg: "RS256", kid: key?.kid, typ: "console-assertion+jwt" })
    expect(await verifiesWith(token, key!)).toBe(true)

    const local = await localIssuer.getPublicJwks()
    expect(local.keys.map((entry) => entry.kid)).not.toContain(key?.kid)
    const localKey = local.keys[0]
    expect(await verifiesWith(token, { n: String(localKey?.n), e: String(localKey?.e) })).toBe(false)
  })

  test("binds the sealed key to its tenant and kid, so a copied ciphertext does not open", async () => {
    const first = await insertTenantAndUser(sql(), "assertion-bound-a")
    const second = await insertTenantAndUser(sql(), "assertion-bound-b")
    const { ConsoleAssertionKeys } = keys
    await ConsoleAssertionKeys.publish(first.tenantId)
    await ConsoleAssertionKeys.publish(second.tenantId)
    const [source] = await rows(first.tenantId)
    await sql()`
      UPDATE "console_assertion_key" SET "private_key_enc" = ${String(source?.private_key_enc)}
      WHERE "tenant_id" = ${second.tenantId}`
    ConsoleAssertionKeys.clearCache()
    await expect(ConsoleAssertionKeys.signingKey(second.tenantId)).rejects.toThrow()
  })

  test("rotates on age: publishes the next key first, promotes it after the lead, then drops the retired key", async () => {
    const { tenantId } = await insertTenantAndUser(sql(), "assertion-rotation")
    const { ConsoleAssertionKeys } = keys
    const [first] = await ConsoleAssertionKeys.publish(tenantId)
    await sql()`
      UPDATE "console_assertion_key" SET "activated_at" = now() - interval '31 days', "created_at" = now() - interval '31 days'
      WHERE "tenant_id" = ${tenantId}`

    const withNext = await ConsoleAssertionKeys.publish(tenantId)
    expect(withNext).toHaveLength(2)
    expect((await rows(tenantId)).map((row) => row.status)).toEqual(["active", "next"])
    expect((await ConsoleAssertionKeys.signingKey(tenantId))?.kid).toBe(first?.kid)

    expect(await ConsoleAssertionKeys.publish(tenantId)).toEqual(withNext)
    await sql()`
      UPDATE "console_assertion_key" SET "created_at" = now() - interval '16 minutes'
      WHERE "tenant_id" = ${tenantId} AND "status" = 'next'`
    const promoted = await ConsoleAssertionKeys.publish(tenantId)
    expect(promoted.map((entry) => entry.kid).sort()).toEqual(withNext.map((entry) => entry.kid).sort())
    const statuses = await rows(tenantId)
    expect(statuses.map((row) => row.status)).toEqual(["retired", "active"])
    const next = withNext.find((entry) => entry.kid !== first?.kid)
    expect((await ConsoleAssertionKeys.signingKey(tenantId))?.kid).toBe(next?.kid)

    await sql()`
      UPDATE "console_assertion_key" SET "retired_at" = now() - interval '16 minutes'
      WHERE "tenant_id" = ${tenantId} AND "status" = 'retired'`
    expect((await ConsoleAssertionKeys.publish(tenantId)).map((entry) => entry.kid)).toEqual([next?.kid])
    expect((await rows(tenantId)).map((row) => row.status)).toEqual(["active"])
  })

  test("keeps one active key when several console instances publish at once", async () => {
    const { tenantId } = await insertTenantAndUser(sql(), "assertion-race")
    const { ConsoleAssertionKeys } = keys
    await Promise.all(Array.from({ length: 5 }, () => ConsoleAssertionKeys.publish(tenantId)))
    const stored = await rows(tenantId)
    expect(stored.filter((row) => row.status === "active")).toHaveLength(1)
    expect(await ConsoleAssertionKeys.publish(tenantId)).toHaveLength(1)
  })
})
