import { eq } from "drizzle-orm"
import { db } from "#db"
import { mcpServerDiscoveryTable, mcpServerTable, mcpToolTable } from "#schema"
import { requireAuth, requireRole, validateCsrf } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { createdResponse, handleError, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { pageResponse, paginate } from "#lib/server/paginate.ts"
import { Page } from "@vindcom/platform-core/http/page"
import { z } from "zod"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { encryptTenantField } from "#lib/server/secret-fields.ts"
import { maskSecrets } from "#lib/server/mcp-utils.ts"
import { buildTenantCredentialColumns } from "#lib/server/mcp-tenant-credential.ts"
import { resolveObserverUserId } from "#lib/server/mcp-discovery-store.ts"
import { assertServerIdentityAvailable, assertUsableOauthClient } from "#lib/server/mcp-oauth-client.ts"
import { ensureOauthClientForPerUser, oauthRegistrationOf } from "#lib/server/mcp-oauth-client-provision.ts"
import { McpServerControlPlane, assertImplementedMcpCredentialMode } from "@vindcom/platform-core/schemas/mcp-server"
import { resolveMcpServerApprovalState } from "#lib/server/mcp-approval.ts"
import { seedTenantDefaultServerGrant } from "#lib/server/mcp-default-grant.ts"
import { queueMcpDiscoveryForSave } from "#lib/server/mcp-discovery-queue.ts"
import { logger } from "#lib/server/server-logger.ts"
import {
  pendingMcpDiscoverySummary,
  summariseMcpDiscoveryRows,
  type McpDiscoverySummaryRow,
} from "#lib/server/mcp-discovery-summary.ts"
import type { RequestHandler } from "./$types"
import { createdOnce } from "#lib/server/created-once.ts"

const NO_STORE = { "Cache-Control": "no-store" }

const ListQuery = z.strictObject({ ...Page.queryShape({ defaultLimit: 100, maxLimit: 200 }) })

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)
    const query = parseInput(ListQuery, Object.fromEntries(new URL(request.url).searchParams))
    const allServers = await db().select().from(mcpServerTable).where(eq(mcpServerTable.tenantId, auth.tenantId))
    const page = paginate(allServers, query, { kind: "mcp-servers", key: (server) => [server.name, server.id] })
    const servers = page.data

    const toolRows = await db()
      .select({ mcpServerId: mcpToolTable.mcpServerId, removedAt: mcpToolTable.removedAt })
      .from(mcpToolTable)
      .where(eq(mcpToolTable.tenantId, auth.tenantId))

    const discoveryRows: McpDiscoverySummaryRow[] = await db()
      .select({
        mcpServerId: mcpServerDiscoveryTable.mcpServerId,
        discoveryStatus: mcpServerDiscoveryTable.discoveryStatus,
        syncError: mcpServerDiscoveryTable.syncError,
        lastSyncedAt: mcpServerDiscoveryTable.lastSyncedAt,
        lastAttemptedAt: mcpServerDiscoveryTable.lastAttemptedAt,
        nextAttemptAt: mcpServerDiscoveryTable.nextAttemptAt,
        consecutiveFailureCount: mcpServerDiscoveryTable.consecutiveFailureCount,
      })
      .from(mcpServerDiscoveryTable)
      .where(eq(mcpServerDiscoveryTable.tenantId, auth.tenantId))

    const liveToolRows = toolRows.filter((row) => row.removedAt === null || row.removedAt === undefined)
    const discoveryByServerId = summariseMcpDiscoveryRows(discoveryRows)

    const data = await Promise.all(
      servers.map(async (server) => ({
        ...(await maskSecrets(server, auth.tenantId)),
        toolCount: liveToolRows.filter((row) => row.mcpServerId === server.id).length,
        discovery: discoveryByServerId.get(server.id) ?? pendingMcpDiscoverySummary(),
      })),
    )
    return pageResponse({ data, nextCursor: page.nextCursor }, NO_STORE)
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    if (auth.session) validateCsrf(request, auth.session)
    const body = await parseBody(request, McpServerControlPlane.Create)
    return await createdOnce("mcp-servers", request, auth, body, async () => {
      assertImplementedMcpCredentialMode(body.credentialMode)

      if (body.oauthClientId) {
        await assertUsableOauthClient(body.oauthClientId, auth.tenantId)
      }

      await assertServerIdentityAvailable(auth.tenantId, { name: body.name, slug: body.slug })

      const provisioned = await ensureOauthClientForPerUser({
        tenantId: auth.tenantId,
        credentialMode: body.credentialMode,
        oauthClientId: body.oauthClientId ?? null,
        serverUrl: body.url,
        label: body.name,
        resolveCreatedBy: () => resolveObserverUserId(auth),
      })
      const oauthClientId = provisioned.oauthClientId

      const approvalState = resolveMcpServerApprovalState()
      const approvedBy = await resolveObserverUserId(auth)

      const secretsEnc =
        Object.keys(body.secrets).length > 0
          ? await encryptTenantField(body.secrets, auth.tenantId, "mcp_server.secrets")
          : null
      const headersEnc =
        Object.keys(body.headers).length > 0
          ? await encryptTenantField(body.headers, auth.tenantId, "mcp_server.headers")
          : null

      const tenantCredentialColumns = await buildTenantCredentialColumns(body.tenantCredential, {
        tenantId: auth.tenantId,
        userId: body.tenantCredential === undefined ? null : approvedBy,
        credentialMode: body.credentialMode,
      })

      const [server] = await db()
        .insert(mcpServerTable)
        .values({
          tenantId: auth.tenantId,
          name: body.name,
          ...(body.slug ? { slug: body.slug } : {}),
          description: body.description,
          type: body.type,
          env: body.env,
          secretsEnc,
          headersEnc,
          url: body.url,
          enabled: body.enabled,
          credentialMode: body.credentialMode,
          ...tenantCredentialColumns,
          oauthClientId,
          resourceIndicator: body.resourceIndicator ?? null,
          requestedScopes: body.requestedScopes,
          approvalState,
          approvedBy,
          approvedByEmail: auth.email,
          approvedAt: new Date(),
          ...(body.connectTimeoutMs === undefined ? {} : { connectTimeoutMs: body.connectTimeoutMs }),
          ...(body.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: body.toolCallTimeoutMs }),
          ...(body.annotationTrust === undefined ? {} : { annotationTrust: body.annotationTrust }),
          ...(body.capturePayloads === undefined ? {} : { capturePayloads: body.capturePayloads }),
        })
        .returning()

      await seedTenantDefaultServerGrant({
        tenantId: auth.tenantId,
        mcpServerId: server.id,
        createdBy: approvedBy,
        createdByEmail: auth.email || null,
      })

      const queuedDiscovery = await queueMcpDiscoveryForSave({
        tenantId: auth.tenantId,
        mcpServerId: server.id,
        before: null,
        after: {
          type: server.type,
          url: server.url,
          slug: server.slug,
          credentialMode: server.credentialMode,
          enabled: server.enabled,
          approvalState: server.approvalState,
          connectTimeoutMs: server.connectTimeoutMs,
          headers: body.headers,
        },
        credentialTouched: false,
      }).catch((error) => {
        logger.error("mcp discovery queue failed after server create", {
          mcpServerId: server.id,
          error: error,
        })
        return null
      })

      await recordConsoleChange(auth, request, 201, {
        resourceId: server.id,
        before: null,
        after: server,
        details: {
          operation: "mcp.server.create",
          credentialMode: body.credentialMode,
          approvalState,
          tenantDefaultGrantSeeded: true,
          oauthClientLinked: Boolean(oauthClientId),
          oauthClientProvisioned: Boolean(oauthClientId) && !body.oauthClientId,
          oauthClientRegistration: provisioned.registration,
          tenantCredentialSet: body.tenantCredential !== undefined && body.tenantCredential !== null,
          ...(queuedDiscovery ? { discoveryQueued: queuedDiscovery } : {}),
        },
      })
      ConfigPublisher.publishConfigChanged(auth.tenantId, "mcp-servers")
      return createdResponse(
        request,
        server.id,
        {
          data: { ...(await maskSecrets(server, auth.tenantId)), oauthRegistration: oauthRegistrationOf(provisioned) },
        },
        NO_STORE,
      )
    })
  } catch (e) {
    return handleError(e)
  }
}
