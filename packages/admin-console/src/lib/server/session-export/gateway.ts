import { nowMs } from "@vindcom/admin-console-core/clock"
import { randomUUID } from "node:crypto"
import { and, eq } from "drizzle-orm"
import { z } from "zod"
import { db } from "#db"
import { sessionExportTable, userTable } from "#schema"
import { SessionExport } from "@vindcom/platform-core/schemas/session-export"
import { ApiError, parseInput } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { gatewaySubjectGroups, parseGroupsHeader } from "#lib/server/gateway-roles.ts"
import {
  canAccessExport,
  gatewayDeleteVerdict,
  parseExportId,
  resolveSubjectActor,
  type ExportAction,
  type ExportActor,
} from "./access"
import { auditExport, type ExportAuditAction, type ExportAuditActor, type ExportAuditDetails } from "./audit"
import { sealExport } from "./crypto"
import { replaceGrants, resolveGrants } from "./grants"
import { consumeReadAllowance, consumeUploadAllowance, SessionExportRateLimited } from "./limits"
import { assertPurposeAllowed, loadEffectivePolicy, resolveExpiry } from "./policy"
import { inTenant, loadExportWithGrants, toRecord } from "./store"
import { CONSOLE_SUBJECT_SPACE } from "#lib/server/subject-space.ts"

const Subject = z.string().min(1).max(256)
const Groups = z.array(z.string().min(1).max(256)).max(500).default([])
const Email = z.string().max(320).default("")

export const GatewayRegisterRequest = z.strictObject({
  ownerSubject: Subject,
  ownerEmail: Email,
  groups: Groups,
  title: SessionExport.Title,
  purpose: SessionExport.Purpose.default("colleague"),
  ttlDays: z.number().int().min(1).max(SessionExport.LIMITS.archiveMaxTtlDays).optional(),
  audience: SessionExport.Audience,
})

export const GatewayViewerRequest = z.strictObject({
  subject: Subject,
  email: Email,
  groups: Groups,
})

export type GatewayPrincipal = { tenantId: string; actor: ExportActor; audit: ExportAuditActor }

export async function resolvePrincipal(subject: string, email: string, groups: readonly string[]) {
  const tenantId = await gatewayDeploymentTenantId()
  const actor = await resolveSubjectActor({
    tenantId,
    subjectId: subject,
    caller: { tenantId, userId: subject, subjectSpace: CONSOLE_SUBJECT_SPACE },
    email,
    groups: await gatewaySubjectGroups(tenantId, subject, groups),
  })
  const audit: ExportAuditActor = { tenantId, subject, email: email || "gateway-service", consoleUserId: actor.userId }
  return { tenantId, actor, audit } satisfies GatewayPrincipal
}

export async function audit(
  principal: GatewayPrincipal,
  request: Request,
  action: ExportAuditAction,
  status: number,
  exportId?: string,
  details?: ExportAuditDetails,
): Promise<void> {
  await auditExport({
    actor: principal.audit,
    request,
    action,
    status,
    exportId,
    details: { origin: "gateway", ...details },
  })
}

export async function deny(
  principal: GatewayPrincipal,
  request: Request,
  attempted: string,
  exportId?: string,
): Promise<never> {
  await audit(principal, request, "denied", 404, exportId, { attempted })
  throw new ApiError(404, "Session export not found")
}

async function rateLimited(principal: GatewayPrincipal, request: Request, attempted: string, run: () => Promise<void>) {
  try {
    await run()
  } catch (error) {
    if (error instanceof SessionExportRateLimited)
      await audit(principal, request, "rate_limited", 429, undefined, { attempted })
    throw error
  }
}

export async function registerGatewayExport(request: Request, body: unknown) {
  const input = parseInput(GatewayRegisterRequest, body)
  const principal = await resolvePrincipal(input.ownerSubject, input.ownerEmail, input.groups)
  const ownerUserId = principal.actor.userId
  if (!ownerUserId) return deny(principal, request, "gateway_register")
  const { policy } = await loadEffectivePolicy(principal.tenantId)
  if (!policy.enabled) {
    await audit(principal, request, "upload_blocked", 403, undefined, { reason: "disabled" })
    throw new ApiError(403, "Session exports are disabled by your administrator", "session_exports_disabled")
  }
  await rateLimited(principal, request, "gateway_register", () =>
    consumeUploadAllowance(principal.tenantId, ownerUserId),
  )
  assertPurposeAllowed(policy, input.purpose)
  const now = new Date(nowMs())
  const expiresAt = resolveExpiry(policy, input.purpose, input.ttlDays, now)
  const grants = await resolveGrants({
    tenantId: principal.tenantId,
    ownerUserId,
    purpose: input.purpose,
    audience: { ...input.audience, access: "view" },
    policy,
  })
  const exportId = randomUUID()
  const sealed = await sealExport(
    { tenantId: principal.tenantId, exportId, ownerUserId, formatVersion: SessionExport.VERSION, contentSha256: null },
    input.title,
    null,
  )
  await inTenant(principal.tenantId, async (tx) => {
    await tx.insert(sessionExportTable).values({
      id: exportId,
      tenantId: principal.tenantId,
      ownerUserId,
      origin: "gateway",
      purpose: input.purpose,
      titleEnc: sealed.titleEnc,
      formatVersion: SessionExport.VERSION,
      producerSurface: "webui",
      expiresAt,
    })
    await replaceGrants(tx, principal.tenantId, exportId, grants)
  })
  await audit(principal, request, "gateway_register", 201, exportId, {
    purpose: input.purpose,
    grantCount: grants.length,
  })
  return { exportId, ownerUserId, purpose: input.purpose, expiresAt: expiresAt.toISOString() }
}

async function authoriseGateway(request: Request, rawId: string | undefined, body: unknown, action: ExportAction) {
  const exportId = parseExportId(rawId)
  const input = parseInput(GatewayViewerRequest, body)
  const principal = await resolvePrincipal(input.subject, input.email, input.groups)
  const loaded = await loadExportWithGrants(principal.tenantId, exportId)
  if (!loaded || loaded.row.origin !== "gateway") return { principal, exportId, loaded: null, decision: null }
  const { policy } = await loadEffectivePolicy(principal.tenantId)
  const decision = canAccessExport(
    principal.actor,
    toRecord(loaded.row),
    loaded.grants,
    action,
    policy,
    new Date(nowMs()),
  )
  return { principal, exportId, loaded, decision }
}

export async function authorizeGatewayExport(request: Request, rawId: string | undefined, body: unknown) {
  const { principal, exportId, loaded, decision } = await authoriseGateway(request, rawId, body, "read_content")
  const subject = principal.actor.userId ?? principal.audit.subject
  await rateLimited(principal, request, "gateway_authorize", () => consumeReadAllowance(principal.tenantId, subject))
  if (!loaded || !decision?.allowed) return deny(principal, request, "gateway_authorize", exportId)
  await audit(principal, request, "gateway_authorize", 200, exportId, {
    via: decision.via,
    purpose: loaded.row.purpose,
  })
  return {
    exportId,
    allowed: true,
    via: decision.via,
    ownerUserId: loaded.row.ownerUserId,
    ownerDisplayName: await ownerDisplayName(principal.tenantId, loaded.row.ownerUserId),
    purpose: loaded.row.purpose,
    expiresAt: loaded.row.expiresAt.toISOString(),
  }
}

async function ownerDisplayName(tenantId: string, ownerUserId: string): Promise<string | null> {
  const [owner] = await db()
    .select({ displayName: userTable.displayName, email: userTable.email })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), eq(userTable.id, ownerUserId)))
    .limit(1)
  return owner?.displayName?.trim() || owner?.email || null
}

export function gatewayViewerFromHeaders(request: Request): unknown {
  return {
    subject: request.headers.get("x-user-subject") ?? "",
    email: "",
    groups: parseGroupsHeader(request.headers.get("x-user-groups")),
  }
}

export async function deleteGatewayExport(request: Request, rawId: string | undefined): Promise<void> {
  const { principal, exportId, loaded, decision } = await authoriseGateway(
    request,
    rawId,
    gatewayViewerFromHeaders(request),
    "delete",
  )
  if (!loaded || !decision) return deny(principal, request, "gateway_delete", exportId)
  const verdict = gatewayDeleteVerdict(principal.actor, toRecord(loaded.row), decision)
  if (verdict === "deny") return deny(principal, request, "gateway_delete", exportId)
  if (verdict === "held") {
    await audit(principal, request, "denied", 409, exportId, { attempted: "gateway_delete", reason: "legal_hold" })
    throw new ApiError(409, "This session export is on legal hold and cannot be deleted", "legal_hold")
  }
  await inTenant(principal.tenantId, (tx) =>
    tx
      .delete(sessionExportTable)
      .where(
        and(
          eq(sessionExportTable.tenantId, principal.tenantId),
          eq(sessionExportTable.id, exportId),
          eq(sessionExportTable.legalHold, false),
        ),
      ),
  )
  await audit(principal, request, "gateway_delete", 204, exportId, { via: decision.via })
}
