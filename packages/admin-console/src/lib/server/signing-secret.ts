import { eq } from "drizzle-orm"
import { Encryption } from "@vindcom/platform-core/security/encryption"
import { db } from "#db"
import { tenantTable } from "#schema"
import { env } from "#runtime-env"

type AuditKeyRow = {
  readonly auditSigningKeyEnc: string
}

export async function getAuditSigningKeyFromRow(tenant: AuditKeyRow): Promise<string> {
  return Encryption.decrypt(tenant.auditSigningKeyEnc, env().ENCRYPTION_KEY)
}

export async function loadAuditSigningKey(tenantId: string): Promise<string | null> {
  const [row] = await db()
    .select({ auditSigningKeyEnc: tenantTable.auditSigningKeyEnc })
    .from(tenantTable)
    .where(eq(tenantTable.id, tenantId))
    .limit(1)
  if (!row) return null
  return getAuditSigningKeyFromRow(row)
}

export async function generateAuditSigningKey(): Promise<{ plaintext: string; encrypted: string }> {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const plaintext = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
  const encrypted = await Encryption.encrypt(plaintext, env().ENCRYPTION_KEY)
  return { plaintext, encrypted }
}
