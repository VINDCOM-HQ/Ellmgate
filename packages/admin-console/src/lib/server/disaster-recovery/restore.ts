import { asc, count } from "drizzle-orm"
import {
  SYSTEM_AUDIT_ACTOR_ID,
  SystemAuditSubject,
  systemAuditDetails,
} from "@vindcom/admin-console-core/system-audit-actor"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { DeploymentRecovery } from "@vindcom/platform-core/security/deployment-recovery"
import { db } from "#db"
import { auditTrailTable, tenantTable } from "#schema"
import { ensureTenant } from "#lib/server/auto-provision.ts"
import { installRestoredActiveKey } from "#lib/server/config-signing-keys.ts"
import { LocalAuth } from "#lib/server/local-auth.ts"
import { logger } from "#lib/server/server-logger.ts"
import { loadRecoveryKeyRow } from "./published-recovery"
import { installRestoredRecoveryKey } from "./recovery-key-store"
import { readRestoreFile, writeRestoreRequest } from "./restore-file"
import {
  createPendingRestore,
  deletePendingRestore,
  loadPendingRestore,
  openPendingSigningKey,
  pendingMatches,
  type PendingRestore,
} from "./restore-pending"
import { signAuditRow } from "#lib/server/audit-signing.ts"

export type RestoreFailure =
  | "unreadable-file"
  | "invalid-file"
  | "deployment-not-empty"
  | "request-file-required"
  | "pending-mismatch"
  | "no-pending-restore"
  | "signing-key-mismatch"
  | "endorsement-invalid"
  | "tenant-id-mismatch"

export type RestoreOutcome =
  | { readonly status: "disabled" }
  | { readonly status: "restored"; readonly deploymentId: string }
  | { readonly status: "already-restored"; readonly deploymentId: string }

export type RestoreOptions = {
  readonly restoreFile: string | undefined
  readonly requestFile?: string | undefined
}

export class DisasterRecoveryError extends Error {
  constructor(readonly code: RestoreFailure) {
    super(`Disaster recovery restore refused: ${code}`)
    this.name = "DisasterRecoveryError"
  }
}

export class DisasterRecoveryPrepared extends Error {
  constructor(readonly signingKid: string) {
    super(
      "Disaster recovery restore prepared. Endorse the signing key in the restore request with the recovery key, add the endorsement to the restore file and restart.",
    )
    this.name = "DisasterRecoveryPrepared"
  }
}

const RESOURCE = "disaster_recovery"

function fail(code: RestoreFailure): never {
  logger.error("disaster recovery restore refused", { event: "dr_restore", outcome: "refused", reason: code })
  throw new DisasterRecoveryError(code)
}

async function audit(tenantId: string, action: string, details: Record<string, unknown>): Promise<void> {
  await db()
    .insert(auditTrailTable)
    .values(
      await signAuditRow({
        tenantId,
        actorId: SYSTEM_AUDIT_ACTOR_ID,
        action,
        resource: RESOURCE,
        details: systemAuditDetails(SystemAuditSubject.DISASTER_RECOVERY, details),
      }),
    )
}

async function tenantIds(): Promise<string[]> {
  const rows = await db().select({ id: tenantTable.id }).from(tenantTable).orderBy(asc(tenantTable.createdAt)).limit(2)
  return rows.map((row) => row.id)
}

async function tenantCount(): Promise<number> {
  const [row] = await db().select({ value: count() }).from(tenantTable)
  return row?.value ?? 0
}

async function alreadyRestored(file: DeploymentRecovery.RestoreFile): Promise<boolean> {
  if (!file.endorsement) return false
  const row = await loadRecoveryKeyRow(file.deploymentId)
  return row?.restoreEndorsementSig === file.endorsement.sig
}

async function refuseNonEmpty(): Promise<never> {
  const [tenantId] = await tenantIds()
  if (tenantId) await audit(tenantId, `${RESOURCE}.restore_refused`, { reason: "deployment-not-empty" })
  return fail("deployment-not-empty")
}

async function prepare(
  file: DeploymentRecovery.RestoreFile,
  existing: PendingRestore | undefined,
  requestFile: string | undefined,
): Promise<never> {
  if (!requestFile) fail("request-file-required")
  if (existing && !pendingMatches(existing, file)) fail("pending-mismatch")
  const pending = existing ?? (await createPendingRestore(file))
  await writeRestoreRequest(requestFile, {
    type: DeploymentRecovery.RESTORE_REQUEST_TYPE,
    v: 1,
    deploymentId: pending.deploymentId,
    recovery: { kid: pending.recoveryKid, publicKey: pending.recoveryPublicKey },
    signingKey: { kid: pending.signingKid, publicKey: pending.signingPublicKey },
  })
  logger.info("disaster recovery restore prepared", {
    event: "dr_restore",
    outcome: "prepared",
    signingKid: pending.signingKid,
  })
  throw new DisasterRecoveryPrepared(pending.signingKid)
}

async function verifiedEndorsement(
  file: DeploymentRecovery.RestoreFile,
  pending: PendingRestore,
): Promise<ConfigSignature.Link> {
  const endorsement = file.endorsement
  if (!endorsement) return fail("invalid-file")
  if (endorsement.kid !== pending.signingKid || endorsement.publicKey !== pending.signingPublicKey) {
    fail("signing-key-mismatch")
  }
  const valid = await DeploymentRecovery.verifyEndorsement({
    deploymentId: file.deploymentId,
    current: file.recovery,
    link: endorsement,
  })
  return valid ? endorsement : fail("endorsement-invalid")
}

function directoryOf(file: DeploymentRecovery.RestoreFile) {
  const directory = file.directory ?? { idpType: "local" as const }
  if (directory.idpType === "local") {
    return { directoryId: "local", idpType: "local", groups: [LocalAuth.LOCAL_ADMIN_GROUP], subject: null }
  }
  return {
    directoryId: directory.directoryId,
    idpType: directory.idpType,
    groups: [...directory.adminGroups],
    subject: directory.adminSubject ?? null,
  }
}

async function complete(file: DeploymentRecovery.RestoreFile, pending: PendingRestore): Promise<RestoreOutcome> {
  const endorsement = await verifiedEndorsement(file, pending)
  const privateKeyPkcs8 = await openPendingSigningKey(pending)
  const directory = directoryOf(file)
  const tenantId = await ensureTenant(directory.directoryId, directory.idpType, directory.groups, directory.subject, {
    tenantId: file.deploymentId,
  })
  if (tenantId !== file.deploymentId) fail("tenant-id-mismatch")
  await installRestoredActiveKey(tenantId, {
    kid: pending.signingKid,
    publicKey: pending.signingPublicKey,
    privateKeyPkcs8,
    endorsement,
  })
  await installRestoredRecoveryKey({ tenantId, recovery: file.recovery, endorsementSig: endorsement.sig })
  await deletePendingRestore(file.deploymentId)
  await audit(tenantId, `${RESOURCE}.restored`, {
    deploymentId: tenantId,
    recoveryKid: file.recovery.kid,
    signingKid: pending.signingKid,
  })
  logger.info("disaster recovery restore completed", { event: "dr_restore", outcome: "restored" })
  return { status: "restored", deploymentId: tenantId }
}

async function resumable(file: DeploymentRecovery.RestoreFile, pending: PendingRestore | undefined): Promise<boolean> {
  if (!pending || !pendingMatches(pending, file) || !file.endorsement) return false
  const ids = await tenantIds()
  return ids.length === 1 && ids[0] === file.deploymentId
}

export async function runDisasterRecoveryRestore(options: RestoreOptions): Promise<RestoreOutcome> {
  if (!options.restoreFile) return { status: "disabled" }
  const read = await readRestoreFile(options.restoreFile)
  if (!read.ok) return fail(read.reason)
  const file = read.file
  if ((await ConfigSignature.deriveKid(file.recovery.publicKey)) !== file.recovery.kid) fail("invalid-file")
  const pending = await loadPendingRestore()
  if ((await tenantCount()) > 0) {
    if (await resumable(file, pending)) return complete(file, pending!)
    if (await alreadyRestored(file)) {
      logger.warn("disaster recovery restore already applied; remove DR_RESTORE_FILE", {
        event: "dr_restore",
        outcome: "already_restored",
      })
      return { status: "already-restored", deploymentId: file.deploymentId }
    }
    return refuseNonEmpty()
  }
  if (!file.endorsement) return prepare(file, pending, options.requestFile)
  if (!pending) fail("no-pending-restore")
  if (!pendingMatches(pending, file)) fail("pending-mismatch")
  return complete(file, pending)
}

export function restoreFromEnvironment(
  environment: Record<string, string | undefined> = process.env,
): Promise<RestoreOutcome> {
  return runDisasterRecoveryRestore({
    restoreFile: environment.DR_RESTORE_FILE?.trim() || undefined,
    requestFile: environment.DR_RESTORE_REQUEST_FILE?.trim() || undefined,
  })
}
