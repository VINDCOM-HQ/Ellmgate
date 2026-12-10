import { asc } from "drizzle-orm"
import { db } from "#db"
import { auditTrailTable, tenantTable } from "#schema"
import { recordUnauthenticatedFailure } from "./audit-auth-failure-sampling"
import { AuditSigningKeyUnavailable, AuditWriteFailed, reportAuditWriteFailure, signAuditRow } from "./audit-signing"
import { deriveAuditTarget } from "./audit-target"
import { auditPathname } from "./request-path"
import { AuditAttribution } from "./audit-attribution"
import type { AuthContext } from "./auth"
import { requestClientAddress } from "#lib/server/client-address.ts"

type AuditRow = typeof auditTrailTable.$inferInsert

async function writeAuditRow(context: string, row: AuditRow): Promise<void> {
  const signed = await signAuditRow(row)
  try {
    await db().insert(auditTrailTable).values(signed)
  } catch (error) {
    reportAuditWriteFailure(context, row.tenantId, error)
    throw new AuditWriteFailed({ cause: error })
  }
}

async function writeAuditRowOrReport(context: string, row: AuditRow): Promise<void> {
  try {
    await writeAuditRow(context, row)
  } catch (error) {
    if (!(error instanceof AuditSigningKeyUnavailable) && !(error instanceof AuditWriteFailed)) {
      reportAuditWriteFailure(context, row.tenantId, error)
    }
  }
}

function isValidUuid(value: string | undefined): value is string {
  if (!value) return false
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}

interface AuditLogOptions {
  forceLog?: boolean
  details?: Record<string, unknown>
  resource?: string
  resourceId?: string
  action?: string
  route?: string | null
  id?: string
}

const SERVICE_ACTOR_ID = "00000000-0000-0000-0000-000000000000"

export async function auditLogSecretAccess(params: {
  tenantId: string
  request: Request
  resource: string
  refs: string[]
  actorId?: string
  actorEmail?: string
}): Promise<void> {
  if (params.refs.length === 0) return
  const url = new URL(params.request.url)
  const refs = [...new Set(params.refs)].sort()
  await writeAuditRow("secret_access", {
    tenantId: params.tenantId,
    actorId: params.actorId ?? SERVICE_ACTOR_ID,
    actorEmail: params.actorEmail ?? "gateway-service",
    action: "decrypt",
    resource: params.resource,
    details: { method: params.request.method, path: auditPathname(url.pathname), refs, count: refs.length },
    ipAddress: requestClientAddress(params.request),
  })
}

const ACCESS_DENIAL_RESOURCE = "api_access"
const AUTHENTICATION_DENIAL_ACTION = "auth_failure"
const AUTHORIZATION_DENIAL_ACTION = "access_denied"
const DEPLOYMENT_TENANT_CACHE_TTL_MS = 5 * 60 * 1000

let deploymentTenantCache: { tenantId: string; fetchedAt: number } | undefined

export async function resolveDeploymentTenantId(): Promise<string | undefined> {
  const cached = deploymentTenantCache
  if (cached && Date.now() - cached.fetchedAt < DEPLOYMENT_TENANT_CACHE_TTL_MS) {
    return cached.tenantId
  }

  const [tenant] = await db()
    .select({ id: tenantTable.id })
    .from(tenantTable)
    .orderBy(asc(tenantTable.createdAt))
    .limit(1)

  if (!tenant) return undefined

  deploymentTenantCache = { tenantId: tenant.id, fetchedAt: Date.now() }
  return tenant.id
}

async function sampleUnauthenticatedFailure(tenantId: string, request: Request, url: URL): Promise<boolean> {
  try {
    const decision = await recordUnauthenticatedFailure({
      tenantId,
      ip: requestClientAddress(request),
      pathname: auditPathname(url.pathname),
    })
    return decision.record
  } catch {
    return true
  }
}

export interface AccessDenialAudit {
  readonly request: Request
  readonly status: number
  readonly auth?: Pick<AuthContext, "tenantId" | "userId" | "email" | "subjectSpace">
  readonly requiredPermission?: string
}

async function accessDenialRow(params: AccessDenialAudit): Promise<AuditRow | null> {
  const tenantId = params.auth?.tenantId ?? (await resolveDeploymentTenantId())
  if (!tenantId) return null

  const url = new URL(params.request.url)
  if (params.status === 401 && !params.auth && !(await sampleUnauthenticatedFailure(tenantId, params.request, url))) {
    return null
  }
  const actor = await AuditAttribution.of(tenantId, params.auth?.userId, params.auth?.subjectSpace)

  return {
    tenantId,
    actorId: actor.actorId,
    actorEmail: params.auth?.email || undefined,
    action: params.status === 401 ? AUTHENTICATION_DENIAL_ACTION : AUTHORIZATION_DENIAL_ACTION,
    resource: ACCESS_DENIAL_RESOURCE,
    details: {
      method: params.request.method,
      path: auditPathname(url.pathname),
      status: params.status,
      outcome: "denied",
      ...(params.requiredPermission ? { requiredPermission: params.requiredPermission } : {}),
      ...AuditAttribution.subjectDetail(actor),
    },
    ipAddress: requestClientAddress(params.request),
  }
}

export async function auditLogAccessDenial(params: AccessDenialAudit): Promise<void> {
  if (params.status !== 401 && params.status !== 403) return
  try {
    const row = await accessDenialRow(params)
    if (row) await writeAuditRowOrReport("access_denial", row)
  } catch (error) {
    reportAuditWriteFailure("access_denial", params.auth?.tenantId, error)
  }
}

export async function auditLogKeyRotationOverdue(params: {
  tenantId: string
  ageDays: number
  periodDays: number
  lastRotated: Date | string
}): Promise<void> {
  await writeAuditRowOrReport("key_rotation_overdue", {
    tenantId: params.tenantId,
    actorId: SERVICE_ACTOR_ID,
    actorEmail: "key-monitor",
    action: "key_rotation_overdue",
    resource: "tenant_data_key",
    details: {
      ageDays: params.ageDays,
      periodDays: params.periodDays,
      lastRotated: String(params.lastRotated),
    },
    ipAddress: "system",
  })
}

export async function auditLogSystemMaintenance(params: {
  label: string
  tenantId: string
  actorEmail: string
  action: string
  resource: string
  details: Record<string, unknown>
}): Promise<void> {
  await writeAuditRowOrReport(params.label, {
    tenantId: params.tenantId,
    actorId: SERVICE_ACTOR_ID,
    actorEmail: params.actorEmail,
    action: params.action,
    resource: params.resource,
    details: params.details,
    ipAddress: "system",
  })
}

export type DataKeyRotationAuditAction =
  | "data_key_rotation_progress"
  | "data_key_rotation_blocked"
  | "data_key_rotation_completed"

export async function auditLogDataKeyRotation(params: {
  tenantId: string
  action: DataKeyRotationAuditAction
  rotationId: string
  details: Record<string, unknown>
}): Promise<void> {
  await writeAuditRowOrReport(params.action, {
    tenantId: params.tenantId,
    actorId: SERVICE_ACTOR_ID,
    actorEmail: "data-key-rotation",
    action: params.action,
    resource: "tenant_data_key",
    resourceId: params.rotationId,
    details: params.details,
    ipAddress: "system",
  })
}

export async function auditLogCanaryTrip(params: {
  tenantId: string
  actorId: string | null
  surface: string
  action: string
  matchCount: number
  tokens: readonly { id: string; kind: string; label: string }[]
  requestId: string | null
  sessionId: string | null
}): Promise<void> {
  await writeAuditRowOrReport("canary_token_tripped", {
    tenantId: params.tenantId,
    actorId: params.actorId ?? SERVICE_ACTOR_ID,
    actorEmail: "gateway",
    action: "canary_token_tripped",
    resource: "canary_token",
    resourceId: params.tokens[0]?.id,
    details: {
      severity: "critical",
      surface: params.surface,
      response: params.action,
      matchCount: params.matchCount,
      tokens: params.tokens.map((token) => ({ id: token.id, kind: token.kind, label: token.label })),
      ...(params.requestId ? { requestId: params.requestId } : {}),
      ...(params.sessionId ? { sessionId: params.sessionId } : {}),
    },
    ipAddress: "system",
  })
}

export async function auditLogSessionAssuranceChange(params: {
  tenantId: string
  issuer: string
  from: string
  to: string
  cause: string
}): Promise<void> {
  await writeAuditRowOrReport("session_assurance_change", {
    tenantId: params.tenantId,
    actorId: SERVICE_ACTOR_ID,
    actorEmail: "session-assurance",
    action: "agent_session_assurance_changed",
    resource: "agent_session_assurance",
    details: { issuer: params.issuer, from: params.from, to: params.to, cause: params.cause },
    ipAddress: "system",
  })
}

export async function auditLogSessionAssurancePending(params: {
  tenantId: string
  issuer: string
  level: string
  pinned: boolean
}): Promise<void> {
  await writeAuditRowOrReport("session_assurance_pending", {
    tenantId: params.tenantId,
    actorId: SERVICE_ACTOR_ID,
    actorEmail: "session-assurance",
    action: "agent_session_assurance_downgrade_pending",
    resource: "agent_session_assurance",
    details: { issuer: params.issuer, level: params.level, pinned: params.pinned },
    ipAddress: "system",
  })
}

export async function auditLogOwnerBreakGlass(params: {
  tenantId: string
  actorId: string
  email: string
  ip: string
}): Promise<void> {
  await writeAuditRow("owner_break_glass", {
    tenantId: params.tenantId,
    actorId: params.actorId,
    actorEmail: params.email,
    action: "local_admin_break_glass",
    resource: "admin_console_login",
    details: { reason: "owner local sign-in while an identity provider is configured" },
    ipAddress: params.ip,
  })
}

export async function auditLogRlsBypass(params: {
  tenantId: string
  actorId: string
  email: string
  ip: string
  armed: boolean
  until?: number
}): Promise<void> {
  await writeAuditRow("rls_bypass", {
    tenantId: params.tenantId,
    actorId: params.actorId,
    actorEmail: params.email,
    action: params.armed ? "admin_rls_bypass_arm" : "admin_rls_bypass_disarm",
    resource: "admin_console_rls",
    details: params.armed
      ? { reason: "owner armed RLS break-glass", expiresAt: params.until ?? null }
      : { reason: "owner disarmed RLS break-glass" },
    ipAddress: params.ip,
  })
}

function presetAuditId(id: string | undefined): { id?: string } {
  return isValidUuid(id) ? { id } : {}
}

const ACTION_BY_METHOD: ReadonlyMap<string, string> = new Map([
  ["POST", "create"],
  ["PUT", "update"],
  ["PATCH", "update"],
  ["DELETE", "delete"],
])

export async function auditLog(
  auth: AuthContext,
  request: Request,
  status: number,
  options?: AuditLogOptions,
): Promise<void> {
  const method = request.method
  if (!options?.forceLog && (method === "GET" || method === "HEAD" || method === "OPTIONS")) {
    return
  }

  const url = new URL(request.url)
  const derived = deriveAuditTarget(auditPathname(url.pathname), options?.route)
  const resource = (options?.resource ?? derived.resource).slice(0, 128)
  const candidateId = options?.resourceId ?? derived.resourceId
  const resourceId = isValidUuid(candidateId) ? candidateId : undefined
  const actor = await AuditAttribution.of(auth.tenantId, auth.userId, auth.subjectSpace)

  await writeAuditRow("request", {
    ...presetAuditId(options?.id),
    tenantId: auth.tenantId,
    actorId: actor.actorId,
    actorEmail: auth.email || undefined,
    action: options?.action ?? ACTION_BY_METHOD.get(method) ?? method.toLowerCase(),
    resource,
    resourceId,
    details: {
      method,
      path: auditPathname(url.pathname),
      status,
      ...AuditAttribution.subjectDetail(actor),
      ...(options?.details ?? {}),
    },
    ipAddress: requestClientAddress(request),
  })
}
