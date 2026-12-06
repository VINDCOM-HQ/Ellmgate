import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomUUID } from "node:crypto"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { DeploymentRecovery } from "@vindcom/platform-core/security/deployment-recovery"
import * as actualEnv from "#runtime-env"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"
import { MIGRATION_CHAIN_TIMEOUT_MS } from "../pg-test-timeouts.test-fixture"

const ENCRYPTION_KEY = "e".repeat(64)
const TENANT_ID = randomUUID()
const EMPTY_TENANT_ID = randomUUID()
const USER_ID = randomUUID()

const available = await scratchPostgresAvailable()
if (!available)
  console.warn("[recovery key store postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#runtime-env", () => ({
  ...actualEnv,
  env: () => ({ ENCRYPTION_KEY, ADMIN_CONSOLE_URL: "https://console.example.test" }),
}))

let scratch: ScratchDatabase | undefined
let sheet: DeploymentRecovery.Sheet | undefined
let deviceAnchor: ConfigSignature.TrustAnchor | undefined

async function seedTenant(id: string): Promise<void> {
  await scratch!.sql`
    INSERT INTO tenant (id, name, slug, entra_directory_id, idp_directory_id, audit_signing_key_enc)
    VALUES (${id}, 'Recovery', ${`recovery-${id}`}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})`
}

async function store() {
  return import("./recovery-key-store")
}

async function verifyLatest(anchor: ConfigSignature.TrustAnchor): Promise<ConfigSignature.VerifyResult> {
  const { signAgentConfigResponse } = await import("#lib/server/config-signing-keys.ts")
  const rawBody = JSON.stringify({ version: "v1" })
  const header = await signAgentConfigResponse({
    tenantId: TENANT_ID,
    userId: USER_ID,
    typ: "config",
    version: "v1",
    rawBody,
    request: new Request("https://console.example.test/api/v1/device/config"),
  })
  return ConfigSignature.verify({ header, rawBody, typ: "config", anchor })
}

describe.skipIf(!available)("deployment recovery key store (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("recovery_key"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    await seedTenant(TENANT_ID)
    await seedTenant(EMPTY_TENANT_ID)
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test(
    "migration 0220 re-runs as a no-op",
    async () => {
      await scratch!.migrate()
      const rows = await scratch!
        .sql`SELECT to_regclass('deployment_recovery_key') AS a, to_regclass('dr_restore_pending') AS b`
      expect(rows[0]).toEqual({ a: "deployment_recovery_key", b: "dr_restore_pending" })
    },
    MIGRATION_CHAIN_TIMEOUT_MS,
  )

  test("the recovery key is generated once and only its public half is stored", async () => {
    const { generateRecoveryKeyOnce, loadRecoveryKeyStatus } = await store()
    const created = await generateRecoveryKeyOnce({ tenantId: TENANT_ID, source: "setup", actorId: null })
    expect(created.created).toBe(true)
    if (!created.created) return
    sheet = created.sheet
    expect(sheet.deploymentId).toBe(TENANT_ID)
    expect((await DeploymentRecovery.parseSheet(JSON.stringify(sheet))).ok).toBe(true)

    const again = await generateRecoveryKeyOnce({ tenantId: TENANT_ID, source: "generated", actorId: null })
    expect(again).toEqual({ created: false })

    const rows = await scratch!.sql`SELECT * FROM deployment_recovery_key`
    expect(rows).toHaveLength(1)
    expect(JSON.stringify(rows)).not.toContain(sheet.privateKey)
    const everything = await scratch!.sql<{ dump: string }[]>`
      SELECT string_agg(row_to_json(t)::text, '') AS dump FROM (SELECT * FROM deployment_recovery_key) t`
    expect(everything[0]!.dump).not.toContain(sheet.privateKey)
    expect(await loadRecoveryKeyStatus(TENANT_ID)).toMatchObject({
      configured: true,
      kid: sheet.kid,
      publicKey: sheet.publicKey,
      source: "setup",
    })
    expect(await loadRecoveryKeyStatus(EMPTY_TENANT_ID)).toEqual({ configured: false })
  })

  test("signed agent responses publish the recovery key so devices pin it", async () => {
    const { loadActivePublicKey, invalidateConfigSigningCache } = await import("#lib/server/config-signing-keys.ts")
    invalidateConfigSigningCache()
    const active = await loadActivePublicKey(TENANT_ID)
    const result = await verifyLatest({ v: 1, tenantId: TENANT_ID, keys: [active] })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.envelope.recovery).toEqual(DeploymentRecovery.publicKeyOf(sheet!))
    expect(result.anchor.recovery).toEqual(DeploymentRecovery.publicKeyOf(sheet!))
    deviceAnchor = result.anchor
  })

  test("rotation without a configured key is refused", async () => {
    const { rotateRecoveryKey } = await store()
    const proof = await DeploymentRecovery.rotate({ ...sheet!, deploymentId: EMPTY_TENANT_ID })
    await expect(
      rotateRecoveryKey({ tenantId: EMPTY_TENANT_ID, link: proof.link, actorId: null }),
    ).rejects.toMatchObject({ code: "not_configured" })
  })

  test("rotation with a proof not signed by the current recovery key is refused", async () => {
    const { rotateRecoveryKey, loadRecoveryKeyStatus } = await store()
    const stranger = await DeploymentRecovery.generateSheet(TENANT_ID)
    const forged = await DeploymentRecovery.rotate(stranger)
    await expect(rotateRecoveryKey({ tenantId: TENANT_ID, link: forged.link, actorId: null })).rejects.toMatchObject({
      code: "invalid_proof",
    })
    await expect(
      rotateRecoveryKey({ tenantId: TENANT_ID, link: { ...forged.link, endorsedBy: sheet!.kid }, actorId: null }),
    ).rejects.toMatchObject({ code: "invalid_proof" })
    const endorsementNotRotation = await DeploymentRecovery.endorseSigningKey({
      sheet: sheet!,
      deploymentId: TENANT_ID,
      subject: DeploymentRecovery.publicKeyOf(stranger),
    })
    await expect(
      rotateRecoveryKey({ tenantId: TENANT_ID, link: endorsementNotRotation, actorId: null }),
    ).rejects.toMatchObject({ code: "invalid_proof" })
    expect(await loadRecoveryKeyStatus(TENANT_ID)).toMatchObject({ kid: sheet!.kid })
  })

  test("rotation with the current key's proof replaces it and devices follow", async () => {
    const { rotateRecoveryKey, loadRecoveryKeyStatus } = await store()
    const rotated = await DeploymentRecovery.rotate(sheet!)
    await rotateRecoveryKey({ tenantId: TENANT_ID, link: rotated.link, actorId: USER_ID })
    await rotateRecoveryKey({ tenantId: TENANT_ID, link: rotated.link, actorId: USER_ID })
    expect(await loadRecoveryKeyStatus(TENANT_ID)).toMatchObject({
      configured: true,
      kid: rotated.sheet.kid,
      source: "rotated",
      rotatedFromKid: sheet!.kid,
    })
    const result = await verifyLatest(deviceAnchor!)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.anchor.recovery).toEqual(DeploymentRecovery.publicKeyOf(rotated.sheet))

    const stale = await DeploymentRecovery.rotate(sheet!)
    await expect(rotateRecoveryKey({ tenantId: TENANT_ID, link: stale.link, actorId: null })).rejects.toMatchObject({
      code: "invalid_proof",
    })
  })
})
