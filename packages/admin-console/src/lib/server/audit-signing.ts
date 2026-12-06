import {
  bindAuditRowSigner,
  type AuditRowSignature,
  type AuditSignableRow,
} from "@vindcom/admin-console-core/audit-signer"
import { auditSignatureContent } from "@vindcom/platform-core/security/audit-integrity"
import { ConfigIntegrity } from "@vindcom/platform-core/security/config-integrity"
import { loadAuditSigningKey } from "./signing-secret"
import { logger } from "./server-logger"

export type { AuditRowSignature, AuditSignableRow } from "@vindcom/admin-console-core/audit-signer"

type KeyFailureReason = "missing" | "unreadable"

export class AuditSigningKeyUnavailable extends Error {
  readonly reason: KeyFailureReason

  constructor(reason: KeyFailureReason, options?: { cause?: unknown }) {
    super("The audit signing key is unavailable; the audit record was not written", options)
    this.name = "AuditSigningKeyUnavailable"
    this.reason = reason
  }
}

export class AuditWriteFailed extends Error {
  constructor(options?: { cause?: unknown }) {
    super("The audit record could not be written", options)
    this.name = "AuditWriteFailed"
  }
}

const KEY_CACHE_TTL_MS = 5 * 60 * 1000
const keyCache = new Map<string, { readonly key: string; readonly fetchedAt: number }>()

export function clearAuditSigningKeyCache(): void {
  keyCache.clear()
}

function errorNameOf(error: unknown): string {
  return error instanceof Error ? error.name : typeof error
}

function keyUnavailable(tenantId: string, reason: KeyFailureReason, cause?: unknown): AuditSigningKeyUnavailable {
  logger.error("audit signing key unavailable; audit record refused", {
    security: true,
    event: "audit_signing_key_unavailable",
    tenantId,
    reason,
    ...(cause === undefined ? {} : { errorName: errorNameOf(cause) }),
  })
  return new AuditSigningKeyUnavailable(reason, { cause })
}

async function requireAuditSigningKey(tenantId: string): Promise<string> {
  const cached = keyCache.get(tenantId)
  if (cached && Date.now() - cached.fetchedAt < KEY_CACHE_TTL_MS) return cached.key
  const loaded = await loadAuditSigningKey(tenantId).then(
    (key) => ({ key }),
    (error: unknown) => ({ error }),
  )
  if ("error" in loaded) throw keyUnavailable(tenantId, "unreadable", loaded.error)
  if (!loaded.key) throw keyUnavailable(tenantId, "missing")
  keyCache.set(tenantId, { key: loaded.key, fetchedAt: Date.now() })
  return loaded.key
}

export async function auditRowSignature(row: AuditSignableRow): Promise<AuditRowSignature> {
  const key = await requireAuditSigningKey(row.tenantId)
  const signedAt = new Date().toISOString()
  const content = auditSignatureContent({
    tenantId: row.tenantId,
    actorId: row.actorId,
    action: row.action,
    resource: row.resource,
    resourceId: row.resourceId ?? null,
    details: row.details ?? null,
    ipAddress: row.ipAddress ?? null,
    signedAt,
  })
  return { signature: await ConfigIntegrity.sign(content, key), signedAt }
}

export async function signAuditRow<T extends AuditSignableRow>(row: T): Promise<T & AuditRowSignature> {
  const signature = await auditRowSignature(row)
  return { ...row, signature: signature.signature, signedAt: signature.signedAt }
}

export async function signAuditRows<T extends AuditSignableRow>(
  rows: readonly T[],
): Promise<Array<T & AuditRowSignature>> {
  return Promise.all(rows.map((row) => signAuditRow(row)))
}

export function bindConsoleAuditSigner(): void {
  bindAuditRowSigner(auditRowSignature)
}

export function reportAuditWriteFailure(context: string, tenantId: string | undefined, error: unknown): void {
  logger.error("audit record could not be written", {
    security: true,
    event: "audit_write_failed",
    context,
    ...(tenantId ? { tenantId } : {}),
    errorName: errorNameOf(error),
  })
}
