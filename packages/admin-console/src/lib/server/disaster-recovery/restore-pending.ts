import { eq } from "drizzle-orm"
import { z } from "zod"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import type { DeploymentRecovery } from "@vindcom/platform-core/security/deployment-recovery"
import { db } from "#db"
import { drRestorePendingTable } from "#schema"
import { decryptWithDekAad, encryptWithDekAad } from "#lib/server/envelope.ts"
import { getKeyProvider } from "#lib/server/key-provider.ts"
import { encodeSealedFieldAad } from "#lib/server/sealed-fields.ts"

export const PENDING_SIGNING_KEY_PURPOSE = "dr-restore-signing-key"

export type PendingRestore = typeof drRestorePendingTable.$inferSelect

const SealedPrivateKey = z.strictObject({ pkcs8: z.string().min(1) })

function pendingAad(deploymentId: string, kid: string): Uint8Array {
  return encodeSealedFieldAad({ tenant: deploymentId, purpose: PENDING_SIGNING_KEY_PURPOSE, kid })
}

function randomDekHex(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex")
}

export async function loadPendingRestore(): Promise<PendingRestore | undefined> {
  const [row] = await db().select().from(drRestorePendingTable).limit(1)
  return row
}

export function pendingMatches(pending: PendingRestore, file: DeploymentRecovery.RestoreFile): boolean {
  return (
    pending.deploymentId === file.deploymentId &&
    pending.recoveryKid === file.recovery.kid &&
    pending.recoveryPublicKey === file.recovery.publicKey
  )
}

export async function createPendingRestore(file: DeploymentRecovery.RestoreFile): Promise<PendingRestore> {
  const provider = getKeyProvider()
  const generated = await ConfigSignature.generateKeyPair()
  const dekHex = randomDekHex()
  await db()
    .insert(drRestorePendingTable)
    .values({
      deploymentId: file.deploymentId,
      recoveryKid: file.recovery.kid,
      recoveryPublicKey: file.recovery.publicKey,
      signingKid: generated.kid,
      signingPublicKey: generated.publicKey,
      signingPrivateKeyEnc: await encryptWithDekAad(
        { pkcs8: generated.privateKeyPkcs8 },
        dekHex,
        pendingAad(file.deploymentId, generated.kid),
      ),
      wrappedDek: await provider.wrapDek(dekHex, file.deploymentId),
      dekProvider: provider.id,
    })
    .onConflictDoNothing()
  const stored = await loadPendingRestore()
  if (!stored) throw new Error("Disaster recovery restore could not be prepared")
  return stored
}

export async function openPendingSigningKey(pending: PendingRestore): Promise<string> {
  const dekHex = await getKeyProvider().unwrapDek(pending.wrappedDek, pending.deploymentId)
  const payload = await decryptWithDekAad<unknown>(
    pending.signingPrivateKeyEnc,
    dekHex,
    pendingAad(pending.deploymentId, pending.signingKid),
  )
  return SealedPrivateKey.parse(payload).pkcs8
}

export async function deletePendingRestore(deploymentId: string): Promise<void> {
  await db().delete(drRestorePendingTable).where(eq(drRestorePendingTable.deploymentId, deploymentId))
}
