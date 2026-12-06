import { and, desc, eq } from "drizzle-orm"
import { db } from "#db"
import { auditTrailTable } from "#schema"
import { auditLog } from "#lib/server/audit.ts"
import type { AuthContext } from "#lib/server/auth.ts"
import { logger } from "#lib/server/server-logger.ts"
import { signAuditRow } from "#lib/server/audit-signing.ts"
import type { SubjectSpace } from "#lib/server/subject-space.ts"

export const AUDIT_RESOURCE = "session_export"
const SYSTEM_ACTOR_ID = "00000000-0000-0000-0000-000000000000"
const ACCESS_LOG_LIMIT = 100

export type ExportAuditAction =
  | "list"
  | "upload"
  | "upload_blocked"
  | "upload_replayed"
  | "view"
  | "read_content"
  | "update"
  | "revoke"
  | "delete"
  | "legal_hold_set"
  | "legal_hold_released"
  | "policy_read"
  | "policy_update"
  | "audience_candidates"
  | "denied"
  | "rate_limited"
  | "gateway_register"
  | "gateway_authorize"
  | "gateway_delete"
  | "purge"

export type ExportAuditDetails = {
  readonly via?: "owner" | "admin" | "grant" | null
  readonly attempted?: string
  readonly purpose?: string
  readonly origin?: string
  readonly scope?: string
  readonly count?: number
  readonly bytes?: number
  readonly redactionCounts?: Readonly<Record<string, number>>
  readonly injectionSuspected?: boolean
  readonly reason?: string
  readonly grantCount?: number
  readonly changed?: readonly string[]
  readonly legalHold?: boolean
}

export type ExportAuditActor = {
  readonly tenantId: string
  readonly subject: string
  readonly subjectSpace?: SubjectSpace
  readonly email: string
  readonly consoleUserId: string | null
}

export function actorFromAuth(auth: AuthContext, consoleUserId: string | null): ExportAuditActor {
  return {
    tenantId: auth.tenantId,
    subject: auth.userId,
    ...(auth.subjectSpace === undefined ? {} : { subjectSpace: auth.subjectSpace }),
    email: auth.email,
    consoleUserId,
  }
}

function asAuthContext(actor: ExportAuditActor): AuthContext {
  return {
    tenantId: actor.tenantId,
    userId: actor.subject,
    ...(actor.subjectSpace === undefined ? {} : { subjectSpace: actor.subjectSpace }),
    email: actor.email,
    roles: [],
    session: null,
  }
}

export async function auditExport(input: {
  actor: ExportAuditActor
  request: Request
  action: ExportAuditAction
  status: number
  exportId?: string
  details?: ExportAuditDetails
}): Promise<void> {
  try {
    await auditLog(asAuthContext(input.actor), input.request, input.status, {
      forceLog: true,
      resource: AUDIT_RESOURCE,
      action: `${AUDIT_RESOURCE}.${input.action}`,
      resourceId: input.exportId,
      details: { ...(input.details ?? {}), actorUserId: input.actor.consoleUserId },
    })
  } catch (error) {
    logger.error("session export audit failed", { error: error })
  }
}

export async function auditSystemEvent(input: {
  tenantId: string
  action: ExportAuditAction
  exportId?: string
  details: ExportAuditDetails
}): Promise<void> {
  try {
    await db()
      .insert(auditTrailTable)
      .values(
        await signAuditRow({
          tenantId: input.tenantId,
          actorId: SYSTEM_ACTOR_ID,
          actorEmail: "session-export-service",
          action: `${AUDIT_RESOURCE}.${input.action}`,
          resource: AUDIT_RESOURCE,
          resourceId: input.exportId,
          details: { ...input.details },
          ipAddress: "system",
        }),
      )
  } catch (error) {
    logger.error("session export system audit failed", {
      error: error,
    })
  }
}

export type AccessLogEntry = {
  readonly at: string
  readonly action: string
  readonly actorEmail: string | null
  readonly status: number | null
  readonly via: string | null
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" ? value : null
}

function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null
}

export async function loadAccessLog(tenantId: string, exportId: string): Promise<AccessLogEntry[]> {
  const rows = await db()
    .select({
      createdAt: auditTrailTable.createdAt,
      action: auditTrailTable.action,
      actorEmail: auditTrailTable.actorEmail,
      details: auditTrailTable.details,
    })
    .from(auditTrailTable)
    .where(
      and(
        eq(auditTrailTable.tenantId, tenantId),
        eq(auditTrailTable.resource, AUDIT_RESOURCE),
        eq(auditTrailTable.resourceId, exportId),
      ),
    )
    .orderBy(desc(auditTrailTable.createdAt))
    .limit(ACCESS_LOG_LIMIT)
  return rows.map((row) => ({
    at: row.createdAt.toISOString(),
    action: row.action.startsWith(`${AUDIT_RESOURCE}.`) ? row.action.slice(AUDIT_RESOURCE.length + 1) : row.action,
    actorEmail: row.actorEmail,
    status: readNumber(row.details?.status),
    via: readString(row.details?.via),
  }))
}
