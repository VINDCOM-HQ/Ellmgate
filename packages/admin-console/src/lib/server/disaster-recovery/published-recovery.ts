import { eq } from "drizzle-orm"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { db } from "#db"
import { deploymentRecoveryKeyTable } from "#schema"

export type RecoveryKeyRow = typeof deploymentRecoveryKeyTable.$inferSelect

export async function loadRecoveryKeyRow(tenantId: string): Promise<RecoveryKeyRow | undefined> {
  const [row] = await db()
    .select()
    .from(deploymentRecoveryKeyTable)
    .where(eq(deploymentRecoveryKeyTable.tenantId, tenantId))
    .limit(1)
  return row
}

export function publishedRecovery(row: RecoveryKeyRow): ConfigSignature.RecoveryKey | undefined {
  const candidate =
    row.rotatedFromKid && row.rotationSig
      ? { kid: row.kid, publicKey: row.publicKey, endorsedBy: row.rotatedFromKid, sig: row.rotationSig }
      : { kid: row.kid, publicKey: row.publicKey }
  const parsed = ConfigSignature.RecoveryKey.safeParse(candidate)
  return parsed.success ? parsed.data : undefined
}

export async function loadPublishedRecovery(tenantId: string): Promise<ConfigSignature.RecoveryKey | undefined> {
  const row = await loadRecoveryKeyRow(tenantId)
  return row ? publishedRecovery(row) : undefined
}
