import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { mcpOauthClientTable, mcpServerTable } from "#schema"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { ApiError, handleError } from "#lib/server/api-utils.ts"
import { openMcpOauthRegistrationAccessToken, summariseMcpOauthClient } from "#lib/server/mcp-oauth-client.ts"
import {
  deregisterMcpDynamicClient,
  type McpDynamicRegistrationFailure,
} from "#lib/server/mcp-oauth-dynamic-registration.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"

const NO_STORE = { "Cache-Control": "no-store" }
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const MCP_OAUTH_CLIENT_IN_USE_CODE = "mcp_oauth_client_in_use"

type UpstreamDeregistration = "succeeded" | "failed" | "not_attempted"

interface ReclaimOutcome {
  readonly upstreamDeregistration: UpstreamDeregistration
  readonly upstreamDeregistrationFailure?: McpDynamicRegistrationFailure
}

function requireOauthClientId(id: string | undefined): string {
  const candidate = id?.trim() ?? ""
  if (!UUID_PATTERN.test(candidate)) throw validationError("id", "Must be a UUID")
  return candidate
}

async function loadOauthClient(oauthClientId: string, tenantId: string) {
  const rows = await db()
    .select()
    .from(mcpOauthClientTable)
    .where(and(eq(mcpOauthClientTable.id, oauthClientId), eq(mcpOauthClientTable.tenantId, tenantId)))
    .limit(1)
  const client = rows.find((row) => row.id === oauthClientId && row.tenantId === tenantId)
  if (!client) throw new ApiError(404, "OAuth application not found")
  return client
}

async function assertNotLinkedToAnyServer(oauthClientId: string, tenantId: string): Promise<void> {
  const rows = await db()
    .select({
      id: mcpServerTable.id,
      tenantId: mcpServerTable.tenantId,
      oauthClientId: mcpServerTable.oauthClientId,
    })
    .from(mcpServerTable)
    .where(and(eq(mcpServerTable.tenantId, tenantId), eq(mcpServerTable.oauthClientId, oauthClientId)))
  const holders = rows.filter((row) => row.tenantId === tenantId && row.oauthClientId === oauthClientId)
  if (holders.length === 0) return
  throw new ApiError(
    409,
    "MCP servers still authorise against this OAuth application. Change their authentication, or link them to another application, before removing it",
    MCP_OAUTH_CLIENT_IN_USE_CODE,
    { details: { holderCount: holders.length } },
  )
}

async function reclaimUpstreamRegistration(
  client: { registrationAccessTokenEnc: string | null; registrationClientUri: string | null },
  tenantId: string,
): Promise<ReclaimOutcome> {
  if (!client.registrationClientUri || !client.registrationAccessTokenEnc) {
    return { upstreamDeregistration: "not_attempted" }
  }

  const registrationAccessToken = await openMcpOauthRegistrationAccessToken(client.registrationAccessTokenEnc, tenantId)
  if (!registrationAccessToken) return { upstreamDeregistration: "not_attempted" }

  const result = await deregisterMcpDynamicClient({
    registrationClientUri: client.registrationClientUri,
    registrationAccessToken,
  })

  if (result.status === "deregistered") return { upstreamDeregistration: "succeeded" }
  return { upstreamDeregistration: "failed", upstreamDeregistrationFailure: result.failure }
}

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    const oauthClientId = requireOauthClientId(params.id)
    const client = await loadOauthClient(oauthClientId, auth.tenantId)
    return Response.json({ data: summariseMcpOauthClient(client) }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    if (auth.session) validateCsrf(request, auth.session)
    const oauthClientId = requireOauthClientId(params.id)

    const client = await loadOauthClient(oauthClientId, auth.tenantId)
    await assertNotLinkedToAnyServer(oauthClientId, auth.tenantId)

    const reclaim = await reclaimUpstreamRegistration(client, auth.tenantId)

    const removed = await db()
      .delete(mcpOauthClientTable)
      .where(and(eq(mcpOauthClientTable.id, oauthClientId), eq(mcpOauthClientTable.tenantId, auth.tenantId)))
      .returning()

    const deleted = removed.find((row) => row.id === oauthClientId && row.tenantId === auth.tenantId)
    if (!deleted) throw new ApiError(404, "OAuth application not found")

    await recordConsoleChange(auth, request, 200, {
      resourceId: deleted.id,
      before: deleted,
      after: null,
      details: {
        operation: "mcp.oauth_client.delete",
        registrationMode: client.registrationMode,
        ...reclaim,
      },
    })

    return Response.json({ data: reclaim }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
