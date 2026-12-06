import { eq } from "drizzle-orm"
import type { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { DeploymentRecovery } from "@vindcom/platform-core/security/deployment-recovery"
import { db } from "#db"
import { deploymentRecoveryKeyTable, type DeploymentRecoveryKeySource } from "#schema"
import { invalidateConfigSigningCache } from "#lib/server/config-signing-keys.ts"
import { loadRecoveryKeyRow, type RecoveryKeyRow } from "./published-recovery"

export type RecoveryKeyErrorCode = "not_configured" | "invalid_proof"

export class RecoveryKeyError extends Error {
  constructor(readonly code: RecoveryKeyErrorCode) {
    super(code === "not_configured" ? "No recovery key is configured" : "The rotation proof is not valid")
    this.name = "RecoveryKeyError"
  }
}

export type RecoveryKeyStatus =
  | { readonly configured: false }
  | {
      readonly configured: true
      readonly kid: string
      readonly publicKey: string
      readonly source: DeploymentRecoveryKeySource
      readonly rotatedFromKid: string | null
      readonly createdAt: string
      readonly updatedAt: string
    }

export type GeneratedRecoveryKey =
  | { readonly created: true; readonly sheet: DeploymentRecovery.Sheet }
  | {
      readonly created: false
    }

function statusOf(row: RecoveryKeyRow | undefined): RecoveryKeyStatus {
  if (!row) return { configured: false }
  return {
    configured: true,
    kid: row.kid,
    publicKey: row.publicKey,
    source: row.source,
    rotatedFromKid: row.rotatedFromKid,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export async function loadRecoveryKeyStatus(tenantId: string): Promise<RecoveryKeyStatus> {
  return statusOf(await loadRecoveryKeyRow(tenantId))
}

export async function generateRecoveryKeyOnce(input: {
  readonly tenantId: string
  readonly source: "setup" | "generated"
  readonly actorId: string | null
}): Promise<GeneratedRecoveryKey> {
  const sheet = await DeploymentRecovery.generateSheet(input.tenantId)
  const inserted = await db()
    .insert(deploymentRecoveryKeyTable)
    .values({
      tenantId: input.tenantId,
      kid: sheet.kid,
      publicKey: sheet.publicKey,
      source: input.source,
      createdBy: input.actorId,
    })
    .onConflictDoNothing()
    .returning({ kid: deploymentRecoveryKeyTable.kid })
  if (inserted.length === 0) return { created: false }
  invalidateConfigSigningCache(input.tenantId)
  return { created: true, sheet }
}

function isSameRotation(row: RecoveryKeyRow, link: ConfigSignature.Link): boolean {
  return (
    row.kid === link.kid &&
    row.publicKey === link.publicKey &&
    row.rotatedFromKid === link.endorsedBy &&
    row.rotationSig === link.sig
  )
}

export async function rotateRecoveryKey(input: {
  readonly tenantId: string
  readonly link: ConfigSignature.Link
  readonly actorId: string | null
}): Promise<RecoveryKeyStatus> {
  const updated = await db().transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(deploymentRecoveryKeyTable)
      .where(eq(deploymentRecoveryKeyTable.tenantId, input.tenantId))
      .for("update")
      .limit(1)
    if (!row) throw new RecoveryKeyError("not_configured")
    if (isSameRotation(row, input.link)) return row
    const valid = await DeploymentRecovery.verifyRotation({
      deploymentId: input.tenantId,
      current: { kid: row.kid, publicKey: row.publicKey },
      link: input.link,
    })
    if (!valid) throw new RecoveryKeyError("invalid_proof")
    const [next] = await tx
      .update(deploymentRecoveryKeyTable)
      .set({
        kid: input.link.kid,
        publicKey: input.link.publicKey,
        source: "rotated",
        rotatedFromKid: input.link.endorsedBy,
        rotationSig: input.link.sig,
        createdBy: input.actorId,
        updatedAt: new Date(),
      })
      .where(eq(deploymentRecoveryKeyTable.tenantId, input.tenantId))
      .returning()
    return next ?? row
  })
  invalidateConfigSigningCache(input.tenantId)
  return statusOf(updated)
}

export async function installRestoredRecoveryKey(input: {
  readonly tenantId: string
  readonly recovery: ConfigSignature.PublicKey
  readonly endorsementSig: string
}): Promise<RecoveryKeyRow> {
  await db()
    .insert(deploymentRecoveryKeyTable)
    .values({
      tenantId: input.tenantId,
      kid: input.recovery.kid,
      publicKey: input.recovery.publicKey,
      source: "restored",
      restoreEndorsementSig: input.endorsementSig,
    })
    .onConflictDoNothing()
  const row = await loadRecoveryKeyRow(input.tenantId)
  if (!row || row.restoreEndorsementSig !== input.endorsementSig) {
    throw new Error("A different recovery key is already installed for this deployment")
  }
  invalidateConfigSigningCache(input.tenantId)
  return row
}
