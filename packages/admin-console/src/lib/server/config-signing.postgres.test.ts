import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import * as actualEnv from "#runtime-env"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"
import { MIGRATION_CHAIN_TIMEOUT_MS } from "./pg-test-timeouts.test-fixture"

const ENCRYPTION_KEY = "c".repeat(64)
const TENANT_ID = randomUUID()
const USER_ID = randomUUID()

const available = await scratchPostgresAvailable()
if (!available) console.warn("[config signing postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#runtime-env", () => ({
  ...actualEnv,
  env: () => ({ ENCRYPTION_KEY, ADMIN_CONSOLE_URL: "https://console.example.test" }),
}))

async function seed(): Promise<void> {
  const { db } = await import("#db")
  const { tenantTable, userTable } = await import("#schema")
  await db()
    .insert(tenantTable)
    .values({
      id: TENANT_ID,
      name: "Config Signing",
      slug: `config-signing-${TENANT_ID}`,
      entraDirectoryId: TENANT_ID,
      idpDirectoryId: TENANT_ID,
      configTtlHours: 24,
      auditSigningKeyEnc: await testAuditSigningKeyEnc(),
    })
  await db().insert(userTable).values({
    id: USER_ID,
    tenantId: TENANT_ID,
    entraObjectId: USER_ID,
    idpUserId: USER_ID,
    email: "signing@example.test",
    displayName: "Signing User",
    authSource: "local",
    enabled: true,
  })
}

function request(nonce?: string): Request {
  return new Request("https://console.example.test/api/v1/device/config", {
    headers: nonce ? { [ConfigSignature.NONCE_HEADER]: nonce } : {},
  })
}

async function signConfig(nonce: string, rawBody: string): Promise<string> {
  const { signAgentConfigResponse } = await import("#lib/server/config-signing-keys.ts")
  return signAgentConfigResponse({
    tenantId: TENANT_ID,
    userId: USER_ID,
    typ: "config",
    version: "v1",
    rawBody,
    request: request(nonce),
  })
}

let scratch: ScratchDatabase | undefined
let pinned: ConfigSignature.TrustAnchor | undefined

describe.skipIf(!available)("config signing keys and master secret rotation (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("config_signing"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    await seed()
  }, 120_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test(
    "migration 0206 re-runs as a no-op on every boot",
    async () => {
      await scratch?.migrate()
      await scratch?.migrate()
      const { db } = await import("#db")
      const { sql } = await import("drizzle-orm")
      const rows = Array.from(await db().execute(sql`SELECT to_regclass('config_signing_key') AS t`))
      expect(rows[0]).toEqual({ t: "config_signing_key" })
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  test("concurrent first use provisions exactly one active key, sealed under the tenant DEK", async () => {
    const { getOrCreateActiveKey } = await import("#lib/server/config-signing-keys.ts")
    const rows = await Promise.all(Array.from({ length: 6 }, () => getOrCreateActiveKey(TENANT_ID)))
    expect(new Set(rows.map((row) => row.kid)).size).toBe(1)
    expect(rows[0]?.privateKeyEnc.startsWith("ek2:")).toBe(true)
    expect(await ConfigSignature.deriveKid(rows[0]!.publicKey)).toBe(rows[0]!.kid)
    pinned = { v: 1, tenantId: TENANT_ID, keys: [{ kid: rows[0]!.kid, publicKey: rows[0]!.publicKey }] }
  })

  test("signed responses verify against the pinned key, echo the nonce and bind the user", async () => {
    const nonce = ConfigSignature.newNonce()
    const rawBody = JSON.stringify({ version: "v1" })
    const header = await signConfig(nonce, rawBody)
    const ok = await ConfigSignature.verify({
      header,
      rawBody,
      typ: "config",
      anchor: pinned!,
      expectedNonce: nonce,
      expectedUserId: USER_ID,
    })
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      expect(ok.envelope.nonce).toBe(nonce)
      expect(ok.envelope.userId).toBe(USER_ID)
    }
    expect(
      await ConfigSignature.verify({ header, rawBody, typ: "config", anchor: pinned!, expectedUserId: randomUUID() }),
    ).toEqual({ ok: false, reason: "user-mismatch" })
  })

  test("a config forged with any other key is rejected", async () => {
    const forger = await ConfigSignature.generateKeyPair()
    const rawBody = JSON.stringify({ version: "v1" })
    const forged = await ConfigSignature.sign({
      privateKey: await ConfigSignature.importPrivateKey(forger.privateKeyPkcs8),
      kid: pinned!.keys[0]!.kid,
      typ: "config",
      tenantId: TENANT_ID,
      userId: USER_ID,
      version: "v1",
      rawBody,
    })
    expect(await ConfigSignature.verify({ header: forged, rawBody, typ: "config", anchor: pinned! })).toEqual({
      ok: false,
      reason: "bad-signature",
    })
  })

  test("rotation announces the next key, then the promoted key keeps old-pinned clients working", async () => {
    const { prepareRotation, promoteRotation, loadPublicKeyInfo, invalidateConfigSigningCache } = await import(
      "#lib/server/config-signing-keys.ts"
    )
    const next = await prepareRotation(TENANT_ID)
    expect((await prepareRotation(TENANT_ID)).kid).toBe(next.kid)
    const rawBody = JSON.stringify({ version: "v1" })
    const announced = await ConfigSignature.verify({
      header: await signConfig(ConfigSignature.newNonce(), rawBody),
      rawBody,
      typ: "config",
      anchor: pinned!,
    })
    expect(announced.ok).toBe(true)
    if (announced.ok) expect(announced.anchor.keys.map((key) => key.kid)).toEqual([pinned!.keys[0]!.kid, next.kid])

    const promoted = await promoteRotation(TENANT_ID)
    expect(promoted.kid).toBe(next.kid)
    invalidateConfigSigningCache()
    const info = await loadPublicKeyInfo(TENANT_ID)
    expect(info.active.kid).toBe(next.kid)
    expect(info.next).toBeUndefined()
    expect(info.chain.map((link) => link.kid)).toContain(next.kid)

    const afterPromotion = await ConfigSignature.verify({
      header: await signConfig(ConfigSignature.newNonce(), rawBody),
      rawBody,
      typ: "config",
      anchor: pinned!,
    })
    expect(afterPromotion.ok).toBe(true)
    if (afterPromotion.ok) expect(afterPromotion.anchor.keys.map((key) => key.kid)).toEqual([next.kid])
    await expect(promoteRotation(TENANT_ID)).rejects.toThrow("No prepared config signing key")
  })
})
