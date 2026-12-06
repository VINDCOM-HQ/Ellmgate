import { eq, and } from "drizzle-orm"
import { db } from "#db"
import { mcpServerTable } from "#schema"
import { requireAuth, requireRole, validateCsrf } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { parseBody, handleError, ApiError } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { encryptTenantField, readTenantField } from "#lib/server/secret-fields.ts"
import { MASKED_SENTINEL, maskSecrets } from "#lib/server/mcp-utils.ts"
import { buildTenantCredentialColumns, clearTenantCredentialColumns } from "#lib/server/mcp-tenant-credential.ts"
import { resolveObserverUserId } from "#lib/server/mcp-discovery-store.ts"
import {
  assertOauthClientPresentForPerUser,
  assertServerIdentityAvailable,
  assertUsableOauthClient,
} from "#lib/server/mcp-oauth-client.ts"
import { ensureOauthClientForPerUser, oauthRegistrationOf } from "#lib/server/mcp-oauth-client-provision.ts"
import {
  MCP_TENANT_CREDENTIAL_MODE,
  McpServerControlPlane,
  assertImplementedMcpCredentialMode,
} from "@vindcom/platform-core/schemas/mcp-server"
import { mcpServerApprovalNeedsAttribution, resolveMcpServerApprovalState } from "#lib/server/mcp-approval.ts"
import { queueMcpDiscoveryForSave } from "#lib/server/mcp-discovery-queue.ts"
import { assertDeploymentTenant } from "#lib/server/gateway-tenant.ts"
import { logger } from "#lib/server/server-logger.ts"
import {
  MCP_CREDENTIAL_PURGE_UNAVAILABLE_CODE,
  purgeMcpServerCredentials,
  type McpCredentialPurgeResult,
} from "#lib/server/mcp-credential-purge.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { changedMcpCallSettings } from "#lib/server/mcp-call-settings.ts"

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const NO_STORE = { "Cache-Control": "no-store" }

function requireServerId(id: string | undefined): string {
  const candidate = id?.trim() ?? ""
  if (!UUID_PATTERN.test(candidate)) throw validationError("id", "Must be a UUID")
  return candidate
}

async function loadServer(serverId: string, tenantId: string) {
  const rows = await db()
    .select()
    .from(mcpServerTable)
    .where(and(eq(mcpServerTable.id, serverId), eq(mcpServerTable.tenantId, tenantId)))
    .limit(1)
  const server = rows.find((row) => row.id === serverId && row.tenantId === tenantId)
  if (!server) throw new ApiError(404, "MCP server not found")
  return server
}

function mergeProtectedFields(
  incoming: Record<string, string> | undefined,
  existing: Record<string, string>,
): Record<string, string> | undefined {
  if (!incoming) return undefined
  const merged: Record<string, string> = {}
  for (const [key, value] of Object.entries(incoming)) {
    merged[key] = value === MASKED_SENTINEL ? (existing[key] ?? "") : value
  }
  return merged
}

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAuth(request)
    const serverId = requireServerId(params.id)
    const server = await loadServer(serverId, auth.tenantId)
    return Response.json({ data: await maskSecrets(server, auth.tenantId) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    if (auth.session) validateCsrf(request, auth.session)
    const serverId = requireServerId(params.id)
    const body = await parseBody(request, McpServerControlPlane.Update)
    const existing = await loadServer(serverId, auth.tenantId)

    if (body.credentialMode !== undefined) {
      assertImplementedMcpCredentialMode(body.credentialMode)
    }

    const credentialMode = body.credentialMode ?? existing.credentialMode
    const requestedOauthClientId = body.oauthClientId === undefined ? existing.oauthClientId : body.oauthClientId

    if (body.oauthClientId) {
      await assertUsableOauthClient(body.oauthClientId, auth.tenantId)
    }

    const provisioned =
      body.oauthClientId === null
        ? { oauthClientId: null, registration: "not_required" as const, registrationFailure: null }
        : await ensureOauthClientForPerUser({
            tenantId: auth.tenantId,
            credentialMode,
            oauthClientId: requestedOauthClientId,
            serverUrl: body.url ?? existing.url,
            label: body.name ?? existing.name,
            resolveCreatedBy: () => resolveObserverUserId(auth),
          })
    const oauthClientId = provisioned.oauthClientId

    assertOauthClientPresentForPerUser(credentialMode, oauthClientId)
    if (body.name !== undefined) {
      await assertServerIdentityAvailable(auth.tenantId, { name: body.name, excludeId: serverId })
    }

    const existingSecrets = await readTenantField<Record<string, string>>(
      existing.secretsEnc,
      auth.tenantId,
      {},
      "mcp_server.secrets",
    )
    const existingHeaders = await readTenantField<Record<string, string>>(
      existing.headersEnc,
      auth.tenantId,
      {},
      "mcp_server.headers",
    )

    const updateData: Record<string, unknown> = { ...body }
    if (oauthClientId !== requestedOauthClientId) updateData.oauthClientId = oauthClientId
    delete updateData.secrets
    delete updateData.headers
    delete updateData.tenantCredential

    const leavesTenantShared =
      credentialMode !== MCP_TENANT_CREDENTIAL_MODE &&
      existing.tenantCredentialEnc !== null &&
      body.tenantCredential === undefined

    const credentialTouched = body.tenantCredential !== undefined || leavesTenantShared
    const credentialActorId = credentialTouched
      ? await resolveObserverUserId(auth)
      : null

    Object.assign(
      updateData,
      leavesTenantShared
        ? clearTenantCredentialColumns(credentialActorId)
        : await buildTenantCredentialColumns(body.tenantCredential, {
            tenantId: auth.tenantId,
            userId: credentialActorId,
            credentialMode,
          }),
    )

    const mergedSecrets = mergeProtectedFields(body.secrets, existingSecrets)
    if (mergedSecrets !== undefined) {
      updateData.secretsEnc =
        Object.keys(mergedSecrets).length > 0
          ? await encryptTenantField(mergedSecrets, auth.tenantId, "mcp_server.secrets")
          : null
    }

    const mergedHeaders = mergeProtectedFields(body.headers, existingHeaders)
    if (mergedHeaders !== undefined) {
      updateData.headersEnc =
        Object.keys(mergedHeaders).length > 0
          ? await encryptTenantField(mergedHeaders, auth.tenantId, "mcp_server.headers")
          : null
    }

    const credentialModeChanged = body.credentialMode !== undefined && body.credentialMode !== existing.credentialMode
    const purge = leavesPerUserCredentials(existing.credentialMode, credentialModeChanged)
      ? await purgeMcpServerCredentials({ mcpServerId: serverId, serverName: existing.name, actor: auth.email ?? null })
      : null
    const purgeDetails = purge === null ? {} : credentialPurgeDetails(purge)
    if (credentialModeChanged) {
      updateData.previousCredentialMode = existing.credentialMode
      updateData.credentialModeChangedAt = new Date()
    }

    const approvalState = resolveMcpServerApprovalState(existing.approvalState)
    updateData.approvalState = approvalState
    if (mcpServerApprovalNeedsAttribution(existing.approvalState)) {
      updateData.approvedBy = credentialActorId ?? (await resolveObserverUserId(auth))
      updateData.approvedByEmail = auth.email
      updateData.approvedAt = new Date()
    }

    const [updated] = await db()
      .update(mcpServerTable)
      .set(updateData)
      .where(and(eq(mcpServerTable.id, serverId), eq(mcpServerTable.tenantId, auth.tenantId)))
      .returning()

    if (!updated) throw new ApiError(404, "MCP server not found")

    const queuedDiscovery = await queueMcpDiscoveryForSave({
      tenantId: auth.tenantId,
      mcpServerId: serverId,
      before: {
        type: existing.type,
        url: existing.url,
        slug: existing.slug,
        credentialMode: existing.credentialMode,
        enabled: existing.enabled,
        approvalState: existing.approvalState,
        connectTimeoutMs: existing.connectTimeoutMs,
        headers: existingHeaders,
      },
      after: {
        type: updated.type,
        url: updated.url,
        slug: updated.slug,
        credentialMode: updated.credentialMode,
        enabled: updated.enabled,
        approvalState: updated.approvalState,
        connectTimeoutMs: updated.connectTimeoutMs,
        headers: mergedHeaders ?? existingHeaders,
      },
      credentialTouched,
    }).catch((error) => {
      logger.error("mcp discovery queue failed after server update", {
        mcpServerId: serverId,
        error: error,
      })
      return null
    })

    const callSettingsChanged = changedMcpCallSettings(existing, body)
    await auditLog(auth, request, 200, {
      details: {
        operation: "mcp.server.update",
        ...(callSettingsChanged ? { callSettingsChanged } : {}),
        ...(credentialModeChanged
          ? { credentialModeFrom: existing.credentialMode, credentialModeTo: credentialMode }
          : {}),
        ...(oauthClientId !== requestedOauthClientId
          ? { oauthClientProvisioned: true, oauthClientRegistration: provisioned.registration }
          : {}),
        approvalState,
        ...(mcpServerApprovalNeedsAttribution(existing.approvalState)
          ? { approvalStateFrom: existing.approvalState }
          : {}),
        ...(body.tenantCredential === undefined
          ? {}
          : { tenantCredentialAction: body.tenantCredential === null ? "cleared" : "replaced" }),
        ...(leavesTenantShared ? { tenantCredentialAction: "cleared_on_mode_change" } : {}),
        ...(queuedDiscovery ? { discoveryQueued: queuedDiscovery } : {}),
        ...purgeDetails,
      },
    })
    ConfigPublisher.publishConfigChanged(auth.tenantId, "mcp-servers")
    return Response.json(
      {
        data: {
          ...(await maskSecrets(updated, auth.tenantId)),
          oauthRegistration: oauthRegistrationOf(provisioned),
          ...purgeDetails,
        },
      },
      { headers: NO_STORE },
    )
  } catch (e) {
    return handleError(e)
  }
}

function leavesPerUserCredentials(previousMode: string, credentialModeChanged: boolean): boolean {
  return credentialModeChanged && previousMode === "per_user_oauth"
}

function credentialPurgeDetails(purge: McpCredentialPurgeResult): Record<string, unknown> {
  if (purge.status === "skipped") {
    return { credentialPurge: purge.status, credentialPurgeReason: purge.reason }
  }
  return {
    credentialPurge: purge.status,
    credentialsPurged: purge.credentialsPurged,
    principalsAffected: purge.principalsAffected,
    upstreamRevocation: purge.upstreamRevocation,
    upstreamRevocationReason: purge.upstreamRevocationReason,
    upstreamTokensRevoked: purge.upstreamTokensRevoked,
    upstreamTokensFailed: purge.upstreamTokensFailed,
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    if (auth.session) validateCsrf(request, auth.session)
    const serverId = requireServerId(params.id)

    const server = await loadServer(serverId, auth.tenantId)
    await assertDeploymentTenant(auth.tenantId)

    const purge = await purgeMcpServerCredentials({
      mcpServerId: serverId,
      serverName: server.name,
      actor: auth.email ?? null,
    })

    const removed = await db()
      .delete(mcpServerTable)
      .where(and(eq(mcpServerTable.id, serverId), eq(mcpServerTable.tenantId, auth.tenantId)))
      .returning()

    const deleted = removed.find((row) => row.id === serverId && row.tenantId === auth.tenantId)
    if (!deleted) throw new ApiError(404, "MCP server not found")

    const purgeDetails = credentialPurgeDetails(purge)
    await auditLog(auth, request, 200, { details: { operation: "mcp.server.delete", ...purgeDetails } })
    ConfigPublisher.publishConfigChanged(auth.tenantId, "mcp-servers")
    return Response.json({ data: purgeDetails }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
