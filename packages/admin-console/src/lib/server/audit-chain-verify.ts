import type { SQL } from "drizzle-orm"
import type { AuditChainReport } from "@vindcom/platform-core/enterprise-contracts/audit-trail"
import { loadAuditSigningKey } from "./signing-secret"
import { loadAuditTrail } from "#lib/server/enterprise/loaders/audit-trail.ts"

export type {
  AuditChainBreak,
  AuditChainBreakKind,
  AuditChainReport,
} from "@vindcom/platform-core/enterprise-contracts/audit-trail"

export type VerifyAuditChainOverrides = {
  readonly batchSize?: number
  readonly execute?: (query: SQL) => Promise<unknown>
  readonly signingKey?: (tenantId: string) => Promise<string | null>
}

export async function verifyAuditChain(
  tenantId: string,
  overrides: VerifyAuditChainOverrides = {},
): Promise<AuditChainReport> {
  const auditTrail = await loadAuditTrail()
  return auditTrail.verifyChain(tenantId, { ...overrides, signingKey: overrides.signingKey ?? loadAuditSigningKey })
}
