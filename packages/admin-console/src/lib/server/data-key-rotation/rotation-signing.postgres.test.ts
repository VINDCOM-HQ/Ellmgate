import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { randomBytes } from "node:crypto"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import * as actualEnv from "#runtime-env"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "../scratch-postgres.test-fixture"
import { MIGRATION_CHAIN_TIMEOUT_MS, SCRATCH_TEARDOWN_TIMEOUT_MS } from "../pg-test-timeouts.test-fixture"
import { seedEveryCommunityFamily, type SeededTenant } from "./families.test-fixture"

const ENCRYPTION_KEY = randomBytes(32).toString("hex")
const CONSOLE = "https://console.example.test"

mock.module("#runtime-env", () => ({
  ...actualEnv,
  env: () => ({ ENCRYPTION_KEY }),
}))

const available = await scratchPostgresAvailable()
if (!available)
  console.warn("[data-key-rotation signing.postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

async function enrolRequest(seeded: SeededTenant): Promise<UserKeyProtocol.EnrollRequestV2> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair
  const deviceKeyPub = ConfigSignature.base64UrlEncode(
    new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
  )
  const nonce = EnrollmentProtocol.newNonce()
  const clientProof = await UserKeyProtocol.computeClientProofV2(seeded.enrollmentKey, {
    consoleUrl: CONSOLE,
    nonce,
    deviceKeyPub,
    makThumbprint: null,
    makProtection: null,
  })
  return { v: 2, tokenId: seeded.ids.enrollment_token ?? "", consoleUrl: CONSOLE, nonce, deviceKeyPub, clientProof }
}

describe.skipIf(!available)("config signing and engine enrolment after a data key rotation (real PostgreSQL)", () => {
  let scratch: ScratchDatabase | undefined

  const sql = () => {
    if (!scratch) throw new Error("scratch database is not ready")
    return scratch.sql
  }

  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("data_key_rotation_signing"), () => true)
    await scratch.migrate()
    const { initDbForScripts } = await import("#db")
    initDbForScripts(scratch.url)
  }, MIGRATION_CHAIN_TIMEOUT_MS)

  afterAll(async () => {
    await scratch?.drop()
  }, SCRATCH_TEARDOWN_TIMEOUT_MS)

  test("signs config with the same pinned key and enrols an engine once every field has moved to the new key", async () => {
    const seeded = await seedEveryCommunityFamily(sql(), "rotation-signing")
    const signing = await import("../config-signing-keys")
    const pinned = await signing.loadActivePublicKey(seeded.tenantId)

    const { startTenantDataKeyRotation } = await import("./start")
    const { runDataKeyRotation } = await import("./runner")
    const { mergeSealedFieldFamilies } = await import("./families")
    const { COMMUNITY_SEALED_FIELD_FAMILIES } = await import("./community-families")
    const rotation = await startTenantDataKeyRotation(seeded.tenantId, seeded.userId)
    expect(
      await runDataKeyRotation(rotation.id, {
        quietMs: 0,
        loadFamilies: async () => mergeSealedFieldFamilies(COMMUNITY_SEALED_FIELD_FAMILIES, { kind: "absent" }),
      }),
    ).toBe("completed")
    const [stored] =
      await sql()`SELECT "private_key_enc" FROM "config_signing_key" WHERE "tenant_id" = ${seeded.tenantId}`
    expect(String(stored?.private_key_enc).startsWith("ek2:k2:")).toBe(true)

    const { clearTenantDekCache } = await import("../tenant-dek")
    clearTenantDekCache()
    signing.invalidateConfigSigningCache(seeded.tenantId)

    const rawBody = JSON.stringify({ config: "after rotation" })
    const nonce = ConfigSignature.newNonce()
    const header = await signing.signAgentConfigResponse({
      tenantId: seeded.tenantId,
      userId: seeded.userId,
      typ: "config",
      version: "1",
      rawBody,
      request: new Request(`${CONSOLE}/api/v1/device/config`, { headers: { [ConfigSignature.NONCE_HEADER]: nonce } }),
    })
    const verified = await ConfigSignature.verify({
      header,
      rawBody,
      typ: "config",
      anchor: ConfigSignature.anchorFromPinnedKey(pinned, seeded.tenantId),
      expectedNonce: nonce,
      expectedUserId: seeded.userId,
    })
    expect(verified.ok).toBe(true)

    const { enroll } = await import("../enrollment/enroll-service")
    const { enrollDeps } = await import("../enrollment/enroll-deps")
    const deps = { ...enrollDeps(), canonicalConsoleUrl: () => CONSOLE, reserveNonce: async () => true }
    const request = await enrolRequest(seeded)
    const outcome = await enroll(deps, request, { clientAddress: "203.0.113.20" })
    expect(outcome).toMatchObject({ ok: true, tenantId: seeded.tenantId, tokenId: seeded.ids.enrollment_token })
    if (!outcome.ok) return
    const enrolment = await ConfigSignature.verify({
      header: outcome.signature,
      rawBody: outcome.rawBody,
      typ: "enrollment",
      anchor: ConfigSignature.anchorFromPinnedKey(pinned, seeded.tenantId),
      expectedUserId: outcome.activationId,
      expectedNonce: request.nonce,
      expectedAudience: await EnrollmentProtocol.deviceKeyThumbprint(request.deviceKeyPub),
    })
    expect(enrolment.ok).toBe(true)
  })
})
