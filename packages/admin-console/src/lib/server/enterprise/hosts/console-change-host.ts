import { and, eq } from "drizzle-orm"
import type { ConsoleChangeHistory } from "@vindcom/platform-core/enterprise-contracts/console-change-history"
import { auditSignatureContent } from "@vindcom/platform-core/security/audit-integrity"
import { ConfigIntegrity } from "@vindcom/platform-core/security/config-integrity"
import { db } from "#db"
import { auditTrailTable } from "#schema"
import { logger } from "#lib/server/server-logger.ts"
import { loadAuditSigningKey } from "#lib/server/signing-secret.ts"

type AuditRow = typeof auditTrailTable.$inferSelect

async function authentic(row: AuditRow): Promise<boolean> {
  if (!row.signature || !row.signedAt) return false
  const key = await loadAuditSigningKey(row.tenantId).catch(() => null)
  if (!key) return false
  const content = auditSignatureContent({
    tenantId: row.tenantId,
    actorId: row.actorId,
    action: row.action,
    resource: row.resource,
    resourceId: row.resourceId ?? null,
    details: row.details ?? null,
    ipAddress: row.ipAddress ?? null,
    signedAt: row.signedAt,
  })
  return ConfigIntegrity.verify(content, row.signature, key)
}

async function auditRow(tenantId: string, auditId: string): Promise<ConsoleChangeHistory.AuditRowView | null> {
  const [row] = await db()
    .select()
    .from(auditTrailTable)
    .where(and(eq(auditTrailTable.tenantId, tenantId), eq(auditTrailTable.id, auditId)))
    .limit(1)
  if (!row) return null
  return {
    id: row.id,
    actorId: row.actorId,
    actorEmail: row.actorEmail ?? null,
    action: row.action,
    resource: row.resource,
    details: row.details ?? null,
    createdAt: row.createdAt.toISOString(),
    authentic: await authentic(row),
  }
}

export function createConsoleChangeHost(): ConsoleChangeHistory.Host {
  return { logger, auditRow }
}
