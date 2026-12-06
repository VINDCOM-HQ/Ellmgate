import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import { createScratchDir, removeScratchDir, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { join } from "node:path"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { DeploymentRecovery } from "@vindcom/platform-core/security/deployment-recovery"
import * as actualEnv from "#runtime-env"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"

const ENCRYPTION_KEY = "d".repeat(64)
const USER_ID = randomUUID()

const available = await scratchPostgresAvailable()
if (!available) console.warn("[disaster recovery postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#runtime-env", () => ({
  ...actualEnv,
  env: () => ({ ENCRYPTION_KEY, ADMIN_CONSOLE_URL: "https://console.example.test" }),
}))

let scratch: ScratchDatabase | undefined
let workScratch: ScratchDir | undefined
let workDir = ""

type Scenario = {
  readonly deploymentId: string
  readonly sheet: DeploymentRecovery.Sheet
  readonly restorePath: string
  readonly requestPath: string
  readonly directory: DeploymentRecovery.Directory
}

async function restoreModule() {
  return import("./restore")
}

async function scenario(): Promise<Scenario> {
  const deploymentId = randomUUID()
  const sheet = await DeploymentRecovery.generateSheet(deploymentId)
  return {
    deploymentId,
    sheet,
    restorePath: join(workDir, `${deploymentId}.restore.json`),
    requestPath: join(workDir, `${deploymentId}.request.json`),
    directory: { idpType: "oidc", directoryId: `https://idp.example.test/${deploymentId}`, adminGroups: ["admins"] },
  }
}

async function writeRestoreFile(s: Scenario, extra: Partial<DeploymentRecovery.RestoreFile> = {}): Promise<void> {
  const document: DeploymentRecovery.RestoreFile = {
    type: DeploymentRecovery.RESTORE_FILE_TYPE,
    v: 1,
    deploymentId: s.deploymentId,
    recovery: DeploymentRecovery.publicKeyOf(s.sheet),
    directory: s.directory,
    ...extra,
  }
  await writeFile(s.restorePath, JSON.stringify(document))
}

async function prepare(s: Scenario): Promise<DeploymentRecovery.RestoreRequest> {
  const { runDisasterRecoveryRestore, DisasterRecoveryPrepared } = await restoreModule()
  await writeRestoreFile(s)
  await expect(
    runDisasterRecoveryRestore({ restoreFile: s.restorePath, requestFile: s.requestPath }),
  ).rejects.toBeInstanceOf(DisasterRecoveryPrepared)
  const parsed = DeploymentRecovery.parseRestoreRequest(await readFile(s.requestPath, "utf8"))
  if (!parsed.success) throw new Error("restore request must parse")
  return parsed.data
}

async function endorse(s: Scenario, request: DeploymentRecovery.RestoreRequest): Promise<ConfigSignature.Link> {
  return DeploymentRecovery.endorseSigningKey({
    sheet: s.sheet,
    deploymentId: s.deploymentId,
    subject: request.signingKey,
  })
}

async function expectFailure(s: Scenario, code: string): Promise<void> {
  const { runDisasterRecoveryRestore, DisasterRecoveryError } = await restoreModule()
  const outcome = runDisasterRecoveryRestore({ restoreFile: s.restorePath, requestFile: s.requestPath })
  await expect(outcome).rejects.toBeInstanceOf(DisasterRecoveryError)
  await expect(outcome).rejects.toMatchObject({ code })
}

async function tenantCount(): Promise<number> {
  const rows = await scratch!.sql<{ count: number }[]>`SELECT count(*)::int AS count FROM tenant`
  return rows[0]!.count
}

async function signedConfig(tenantId: string): Promise<{ header: string; rawBody: string }> {
  const { signAgentConfigResponse, invalidateConfigSigningCache } = await import("#lib/server/config-signing-keys.ts")
  invalidateConfigSigningCache()
  const rawBody = JSON.stringify({ version: "restored" })
  const header = await signAgentConfigResponse({
    tenantId,
    userId: USER_ID,
    typ: "config",
    version: "restored",
    rawBody,
    request: new Request("https://console.example.test/api/v1/device/config"),
  })
  return { header, rawBody }
}

const IDLE_WAIT_MS = 10_000
const IDLE_POLL_MS = 25

async function busyConnections(): Promise<number> {
  const rows = await scratch!.sql<{ busy: number }[]>`
    SELECT count(*)::int AS busy FROM pg_stat_activity
    WHERE datname = current_database() AND pid <> pg_backend_pid() AND state NOT IN ('idle')`
  return rows[0]!.busy
}

async function untilNoOtherWork(deadline: number): Promise<void> {
  if ((await busyConnections()) === 0) return
  if (Date.now() > deadline) throw new Error("the previous test left work running against the scratch database")
  await Bun.sleep(IDLE_POLL_MS)
  return untilNoOtherWork(deadline)
}

async function resetDatabase(): Promise<void> {
  await untilNoOtherWork(Date.now() + IDLE_WAIT_MS)
  await scratch!.sql`DELETE FROM dr_restore_pending`
  await scratch!.sql`TRUNCATE tenant CASCADE`
  const { clearTenantDekCache } = await import("#lib/server/tenant-dek.ts")
  clearTenantDekCache()
}

describe.skipIf(!available)("disaster recovery restore at startup (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("dr_restore"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    workScratch = await createScratchDir("ellmgate-dr")
    workDir = workScratch.path
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
    await removeScratchDir(workScratch)
  }, 60_000)

  beforeEach(resetDatabase)

  test("does nothing when no restore file is configured", async () => {
    const { runDisasterRecoveryRestore } = await restoreModule()
    expect(await runDisasterRecoveryRestore({ restoreFile: undefined })).toEqual({ status: "disabled" })
    expect(await tenantCount()).toBe(0)
  })

  test("prepare generates one sealed signing key, writes the request and stops the boot", async () => {
    const s = await scenario()
    const first = await prepare(s)
    expect(first.deploymentId).toBe(s.deploymentId)
    expect(first.recovery).toEqual(DeploymentRecovery.publicKeyOf(s.sheet))
    expect(await ConfigSignature.deriveKid(first.signingKey.publicKey)).toBe(first.signingKey.kid)
    const second = await prepare(s)
    expect(second.signingKey).toEqual(first.signingKey)
    const pending = await scratch!.sql<{ signing_private_key_enc: string; wrapped_dek: string }[]>`
      SELECT signing_private_key_enc, wrapped_dek FROM dr_restore_pending`
    expect(pending).toHaveLength(1)
    expect(pending[0]!.signing_private_key_enc.startsWith("ek2:")).toBe(true)
    expect(await tenantCount()).toBe(0)
  })

  test("prepare refuses without a request file path", async () => {
    const s = await scenario()
    await writeRestoreFile(s)
    const { runDisasterRecoveryRestore, DisasterRecoveryError } = await restoreModule()
    const outcome = runDisasterRecoveryRestore({ restoreFile: s.restorePath, requestFile: undefined })
    await expect(outcome).rejects.toBeInstanceOf(DisasterRecoveryError)
    await expect(outcome).rejects.toMatchObject({ code: "request-file-required" })
  })

  test("a malformed or unreadable restore file is refused", async () => {
    const s = await scenario()
    await writeFile(s.restorePath, JSON.stringify({ type: DeploymentRecovery.RESTORE_FILE_TYPE, v: 1, token: "x" }))
    await expectFailure(s, "invalid-file")
    await expectFailure({ ...s, restorePath: join(workDir, "missing.json") }, "unreadable-file")
    expect(await tenantCount()).toBe(0)
  })

  test("a successful restore yields signatures that verify against an anchor pinned to the recovery key", async () => {
    const s = await scenario()
    const request = await prepare(s)
    await writeRestoreFile(s, { endorsement: await endorse(s, request) })
    const { runDisasterRecoveryRestore } = await restoreModule()
    expect(await runDisasterRecoveryRestore({ restoreFile: s.restorePath, requestFile: s.requestPath })).toEqual({
      status: "restored",
      deploymentId: s.deploymentId,
    })

    const tenants = await scratch!.sql<{ id: string }[]>`SELECT id FROM tenant`
    expect(tenants.map((row) => row.id)).toEqual([s.deploymentId])
    expect(await scratch!.sql`SELECT 1 FROM dr_restore_pending`).toHaveLength(0)
    const recovery = await scratch!.sql<{ kid: string; source: string }[]>`
      SELECT kid, source FROM deployment_recovery_key WHERE tenant_id = ${s.deploymentId}`
    expect([...recovery]).toEqual([{ kid: s.sheet.kid, source: "restored" }])
    const audit = await scratch!.sql<{ action: string; actor_id: string; details: Record<string, unknown> }[]>`
      SELECT action, actor_id, details FROM audit_trail WHERE tenant_id = ${s.deploymentId} AND action LIKE 'disaster_recovery.%'`
    expect(audit.map((row) => row.action)).toEqual(["disaster_recovery.restored"])
    expect(audit[0]!.actor_id).toBe("00000000-0000-0000-0000-000000000000")
    expect(audit[0]!.details.subject).toBe("disaster-recovery")
    expect(JSON.stringify(audit[0]!.details)).not.toContain(s.sheet.privateKey)
    const roles = await scratch!.sql<{ name: string }[]>`SELECT name FROM role WHERE tenant_id = ${s.deploymentId}`
    expect(roles.map((row) => row.name)).toContain("Global Administrator")

    const oldDeviceKey = await ConfigSignature.generateKeyPair()
    const pinned: ConfigSignature.TrustAnchor = {
      v: 1,
      tenantId: s.deploymentId,
      keys: [{ kid: oldDeviceKey.kid, publicKey: oldDeviceKey.publicKey }],
      recovery: DeploymentRecovery.publicKeyOf(s.sheet),
    }
    const { header, rawBody } = await signedConfig(s.deploymentId)
    const verified = await ConfigSignature.verify({ header, rawBody, typ: "config", anchor: pinned })
    expect(verified.ok).toBe(true)
    if (verified.ok) {
      expect(verified.anchor.keys.map((key) => key.kid)).toEqual([request.signingKey.kid])
      expect(verified.anchor.recovery).toEqual(DeploymentRecovery.publicKeyOf(s.sheet))
      expect(verified.envelope.recovery).toEqual(DeploymentRecovery.publicKeyOf(s.sheet))
    }

    const foreign = await DeploymentRecovery.generateSheet(s.deploymentId)
    expect(
      await ConfigSignature.verify({
        header,
        rawBody,
        typ: "config",
        anchor: { ...pinned, recovery: DeploymentRecovery.publicKeyOf(foreign) },
      }),
    ).toEqual({ ok: false, reason: "unknown-key" })
  })

  test("restarting with the same restore file after success is a no-op", async () => {
    const s = await scenario()
    const request = await prepare(s)
    await writeRestoreFile(s, { endorsement: await endorse(s, request) })
    const { runDisasterRecoveryRestore } = await restoreModule()
    await runDisasterRecoveryRestore({ restoreFile: s.restorePath, requestFile: s.requestPath })
    expect(await runDisasterRecoveryRestore({ restoreFile: s.restorePath, requestFile: s.requestPath })).toEqual({
      status: "already-restored",
      deploymentId: s.deploymentId,
    })
    expect(await tenantCount()).toBe(1)
  })

  test("a restore is refused and audited when the database already has a tenant", async () => {
    const existing = await scenario()
    const existingRequest = await prepare(existing)
    await writeRestoreFile(existing, { endorsement: await endorse(existing, existingRequest) })
    const { runDisasterRecoveryRestore } = await restoreModule()
    await runDisasterRecoveryRestore({ restoreFile: existing.restorePath, requestFile: existing.requestPath })

    const intruder = await scenario()
    await writeRestoreFile(intruder)
    await expectFailure(intruder, "deployment-not-empty")
    const forged = await scenario()
    await writeRestoreFile(forged, {
      deploymentId: existing.deploymentId,
      endorsement: await DeploymentRecovery.endorseSigningKey({
        sheet: { ...forged.sheet, deploymentId: existing.deploymentId },
        deploymentId: existing.deploymentId,
        subject: existingRequest.signingKey,
      }),
    })
    await expectFailure(forged, "deployment-not-empty")

    expect(await tenantCount()).toBe(1)
    expect(await scratch!.sql`SELECT 1 FROM dr_restore_pending`).toHaveLength(0)
    const refusals = await scratch!.sql<{ actor_id: string; details: { reason: string; subject: string } }[]>`
      SELECT actor_id, details FROM audit_trail WHERE action = 'disaster_recovery.restore_refused'`
    expect(refusals.map((row) => row.details.reason)).toEqual(["deployment-not-empty", "deployment-not-empty"])
    expect(new Set(refusals.map((row) => row.actor_id))).toEqual(new Set(["00000000-0000-0000-0000-000000000000"]))
    expect(new Set(refusals.map((row) => row.details.subject))).toEqual(new Set(["disaster-recovery"]))
  })

  test("an endorsement signed by a different recovery key is rejected", async () => {
    const s = await scenario()
    const request = await prepare(s)
    const wrongSheet = { ...(await DeploymentRecovery.generateSheet(s.deploymentId)) }
    const wrong = await DeploymentRecovery.endorseSigningKey({
      sheet: wrongSheet,
      deploymentId: s.deploymentId,
      subject: request.signingKey,
    })
    await writeRestoreFile(s, { endorsement: { ...wrong, endorsedBy: s.sheet.kid } })
    await expectFailure(s, "endorsement-invalid")
    await writeRestoreFile(s, { endorsement: wrong })
    await expectFailure(s, "endorsement-invalid")
    expect(await tenantCount()).toBe(0)
  })

  test("a restore file naming a different recovery key than the prepared one is rejected", async () => {
    const s = await scenario()
    const request = await prepare(s)
    const other = await DeploymentRecovery.generateSheet(s.deploymentId)
    await writeRestoreFile(s, {
      recovery: DeploymentRecovery.publicKeyOf(other),
      endorsement: await DeploymentRecovery.endorseSigningKey({
        sheet: other,
        deploymentId: s.deploymentId,
        subject: request.signingKey,
      }),
    })
    await expectFailure(s, "pending-mismatch")
    expect(await tenantCount()).toBe(0)
  })

  test("a tampered endorsement is rejected", async () => {
    const s = await scenario()
    const request = await prepare(s)
    const endorsement = await endorse(s, request)
    const flipped = endorsement.sig.startsWith("A") ? `B${endorsement.sig.slice(1)}` : `A${endorsement.sig.slice(1)}`
    await writeRestoreFile(s, { endorsement: { ...endorsement, sig: flipped } })
    await expectFailure(s, "endorsement-invalid")

    const swapped = await ConfigSignature.generateKeyPair()
    await writeRestoreFile(s, {
      endorsement: { ...endorsement, kid: swapped.kid, publicKey: swapped.publicKey },
    })
    await expectFailure(s, "signing-key-mismatch")

    const otherDeployment = randomUUID()
    const crossDeployment = await DeploymentRecovery.endorseSigningKey({
      sheet: { ...s.sheet, deploymentId: otherDeployment },
      deploymentId: otherDeployment,
      subject: request.signingKey,
    })
    await writeRestoreFile(s, { endorsement: crossDeployment })
    await expectFailure(s, "endorsement-invalid")
    expect(await tenantCount()).toBe(0)
  })

  test("an endorsement without a prepared signing key is refused", async () => {
    const s = await scenario()
    const stray = await ConfigSignature.generateKeyPair()
    await writeRestoreFile(s, {
      endorsement: await DeploymentRecovery.endorseSigningKey({
        sheet: s.sheet,
        deploymentId: s.deploymentId,
        subject: { kid: stray.kid, publicKey: stray.publicKey },
      }),
    })
    await expectFailure(s, "no-pending-restore")
  })

  test("a local-mode restore binds the Admin role to the local owner group", async () => {
    const s = await scenario()
    const local: Scenario = { ...s, directory: { idpType: "local" } }
    const request = await prepare(local)
    await writeRestoreFile(local, { endorsement: await endorse(local, request) })
    const { runDisasterRecoveryRestore } = await restoreModule()
    await runDisasterRecoveryRestore({ restoreFile: local.restorePath, requestFile: local.requestPath })
    const tenants = await scratch!.sql<{ id: string; idp_directory_id: string; idp_type: string }[]>`
      SELECT id, idp_directory_id, idp_type FROM tenant`
    expect([...tenants]).toEqual([{ id: s.deploymentId, idp_directory_id: "local", idp_type: "local" }])
    const admin = await scratch!.sql<{ idp_group_ids: string[] }[]>`
      SELECT idp_group_ids FROM role WHERE tenant_id = ${s.deploymentId} AND name = 'Global Administrator'`
    expect(admin[0]?.idp_group_ids).toContain("local_admin_group")
  })
})
