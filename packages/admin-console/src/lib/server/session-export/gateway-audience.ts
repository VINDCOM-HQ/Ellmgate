import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq } from "drizzle-orm"
import { sessionExportTable } from "#schema"
import { GatewayUsageApi } from "@vindcom/platform-core/internal-api/gateway-usage"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { ApiError, parseInput } from "#lib/server/api-utils.ts"
import { isLive, parseExportId, type ExportGrant } from "./access"
import {
  audit,
  deny,
  gatewayViewerFromHeaders,
  GatewayViewerRequest,
  resolvePrincipal,
  type GatewayPrincipal,
} from "./gateway"
import { replaceGrants, resolveGrants } from "./grants"
import { assertPurposeAllowed, loadEffectivePolicy } from "./policy"
import { inTenant, loadExportWithGrants, selectExport, toPurpose, toRecord, type ExportRow } from "./store"
import { describeGrants, statusOf } from "./view"

const HELD_MESSAGE = "This session export is on legal hold and its audience cannot be changed"
const INACTIVE_MESSAGE = "This session export has expired or been revoked"
const EMPTY_AUDIENCE_MESSAGE = "Choose at least one person, role or department, or stop sharing instead"

type OwnedExport = {
  readonly principal: GatewayPrincipal
  readonly exportId: string
  readonly row: ExportRow
  readonly grants: readonly ExportGrant[]
}

async function loadOwnedExport(request: Request, exportId: string, attempted: string): Promise<OwnedExport> {
  const viewer = parseInput(GatewayViewerRequest, gatewayViewerFromHeaders(request))
  const principal = await resolvePrincipal(viewer.subject, viewer.email, viewer.groups)
  const loaded = await loadExportWithGrants(principal.tenantId, exportId)
  const ownerUserId = principal.actor.userId
  if (!loaded || loaded.row.origin !== "gateway" || ownerUserId === null || loaded.row.ownerUserId !== ownerUserId) {
    return deny(principal, request, attempted, exportId)
  }
  return { principal, exportId, row: loaded.row, grants: loaded.grants }
}

async function audienceView(
  tenantId: string,
  row: ExportRow,
  grants: readonly ExportGrant[],
): Promise<GatewayUsageApi.SessionExportAudienceView> {
  return {
    exportId: row.id,
    purpose: toPurpose(row.purpose),
    status: statusOf(row, new Date(nowMs())),
    expiresAt: row.expiresAt.toISOString(),
    legalHold: row.legalHold,
    audience: await describeGrants(tenantId, grants),
  }
}

async function refuse(
  owned: OwnedExport,
  request: Request,
  status: number,
  code: string,
  message: string,
): Promise<never> {
  await audit(owned.principal, request, "denied", status, owned.exportId, { attempted: "gateway_update", reason: code })
  throw new ApiError(status, message, code)
}

function changeRefusal(row: ExportRow, now: Date): { code: string; message: string } | null {
  if (row.legalHold) return { code: GatewayUsageApi.SESSION_EXPORT_LEGAL_HOLD, message: HELD_MESSAGE }
  if (!isLive(toRecord(row), now)) return { code: GatewayUsageApi.SESSION_EXPORT_INACTIVE, message: INACTIVE_MESSAGE }
  return null
}

export async function readGatewayAudience(
  request: Request,
  rawId: string | undefined,
): Promise<GatewayUsageApi.SessionExportAudienceView> {
  const owned = await loadOwnedExport(request, parseExportId(rawId), "gateway_view")
  await audit(owned.principal, request, "gateway_view", 200, owned.exportId, { via: "owner" })
  return audienceView(owned.principal.tenantId, owned.row, owned.grants)
}

export async function updateGatewayAudience(
  request: Request,
  rawId: string | undefined,
  body: unknown,
): Promise<GatewayUsageApi.SessionExportAudienceView> {
  const exportId = parseExportId(rawId)
  const input = parseInput(GatewayUsageApi.SessionExportAudienceUpdate, body)
  const owned = await loadOwnedExport(request, exportId, "gateway_update")
  const { principal, row } = owned
  const blocked = changeRefusal(row, new Date(nowMs()))
  if (blocked) return refuse(owned, request, 409, blocked.code, blocked.message)
  const { policy } = await loadEffectivePolicy(principal.tenantId)
  if (!policy.enabled) {
    return refuse(owned, request, 403, "session_exports_disabled", "Session exports are disabled by your administrator")
  }
  const purpose = toPurpose(row.purpose)
  assertPurposeAllowed(policy, purpose)
  const grants = await resolveGrants({
    tenantId: principal.tenantId,
    ownerUserId: row.ownerUserId,
    purpose,
    audience: { ...input.audience, access: "view" },
    policy,
  })
  if (grants.length === 0) throw validationError("audience", EMPTY_AUDIENCE_MESSAGE)
  const updated = await inTenant(principal.tenantId, async (tx) => {
    const current = await selectExport(tx, principal.tenantId, exportId)
    const now = new Date(nowMs())
    const raced = current ? changeRefusal(current, now) : null
    if (!current || raced) return { current, raced }
    await replaceGrants(tx, principal.tenantId, exportId, grants)
    await tx
      .update(sessionExportTable)
      .set({ updatedAt: now })
      .where(and(eq(sessionExportTable.tenantId, principal.tenantId), eq(sessionExportTable.id, exportId)))
    return { current, raced: null }
  })
  if (!updated.current) return deny(principal, request, "gateway_update", exportId)
  if (updated.raced) return refuse(owned, request, 409, updated.raced.code, updated.raced.message)
  await audit(principal, request, "gateway_update", 200, exportId, {
    via: "owner",
    changed: ["audience"],
    grantCount: grants.length,
  })
  return audienceView(principal.tenantId, updated.current, grants)
}
