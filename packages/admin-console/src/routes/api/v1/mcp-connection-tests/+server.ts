import { z } from "zod"
import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { mcpServerTable } from "#schema"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import type { AuthContext } from "#lib/server/auth.ts"
import { parseBody, handleError, ApiError } from "#lib/server/api-utils.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { logger } from "#lib/server/server-logger.ts"
import { hasAuthorizationHeader, normalizeMcpHeaders } from "#lib/mcp-headers.ts"
import { testMcpServerConnection } from "#lib/server/mcp-connection-test.ts"
import type { McpRemoteServerType } from "#lib/server/mcp-connection-test.ts"
import { readTenantField } from "#lib/server/secret-fields.ts"
import { MASKED_SENTINEL } from "#lib/server/mcp-utils.ts"
import { resolveTenantCredentialHeader } from "#lib/server/mcp-tenant-credential-read.ts"
import { previewMcpOauthRegistration } from "#lib/server/mcp-oauth-client-provision.ts"
import type { McpOauthRegistrationPreview } from "#lib/server/mcp-oauth-client-provision.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"

const HEADER_NAME_PATTERN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/
const HEADER_VALUE_PATTERN = /^[\t\x20-\x7e]+$/
const NO_STORE = { "Cache-Control": "no-store" }

const headerNameSchema = z.string().regex(HEADER_NAME_PATTERN, "Header name is not a valid HTTP token")

const headerValueSchema = z
  .string()
  .min(1)
  .max(8192)
  .refine((value) => value !== MASKED_SENTINEL, "Masked header values cannot be sent to an MCP endpoint")
  .refine((value) => HEADER_VALUE_PATTERN.test(value), "Header value contains unsupported characters")

const headersSchema = z.record(headerNameSchema, headerValueSchema)

const httpsUrlSchema = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      return new URL(value).protocol === "https:"
    } catch {
      return false
    }
  }, "MCP endpoint URL must be a valid HTTPS address")

const storedServerSchema = z.strictObject({
  serverId: z.uuid(),
})

const adHocServerSchema = z.strictObject({
  type: z.enum(["remote", "sse"]),
  url: httpsUrlSchema,
  headers: headersSchema.optional(),
})

const testMcpServerSchema = z.union([storedServerSchema, adHocServerSchema], {
  error: "Supply either serverId (to test a saved server) or type and url (to test an unsaved one), never both",
})

interface RemoteTestTarget {
  readonly type: McpRemoteServerType
  readonly url: string
  readonly headers: Record<string, string>
  readonly credentialSupplied: boolean
}

function isRemoteServerType(value: string): value is McpRemoteServerType {
  return value === "remote" || value === "sse"
}

async function resolveStoredTarget(serverId: string, tenantId: string): Promise<RemoteTestTarget> {
  const [server] = await db()
    .select({
      type: mcpServerTable.type,
      url: mcpServerTable.url,
      headersEnc: mcpServerTable.headersEnc,
      credentialMode: mcpServerTable.credentialMode,
      tenantCredentialEnc: mcpServerTable.tenantCredentialEnc,
      tenantCredentialHeader: mcpServerTable.tenantCredentialHeader,
      tenantCredentialScheme: mcpServerTable.tenantCredentialScheme,
    })
    .from(mcpServerTable)
    .where(and(eq(mcpServerTable.id, serverId), eq(mcpServerTable.tenantId, tenantId)))
    .limit(1)

  if (!server) {
    throw new ApiError(404, "MCP server not found")
  }

  if (!isRemoteServerType(server.type)) {
    throw validationError("serverId", "Only remote MCP servers can be connection tested")
  }

  if (!server.url) {
    throw validationError("serverId", "This MCP server has no endpoint URL to test")
  }

  const storedHeaders = await readTenantField<Record<string, string>>(
    server.headersEnc,
    tenantId,
    {},
    "mcp_server.headers",
  )
  const credentialHeader = await resolveTenantCredentialHeader(server, tenantId)

  return {
    type: server.type,
    url: server.url,
    headers: normalizeMcpHeaders({ ...storedHeaders, ...credentialHeader }),
    credentialSupplied: Object.keys(credentialHeader).length > 0 || hasAuthorizationHeader(storedHeaders),
  }
}

async function describeOauthRegistration(
  tenantId: string,
  serverUrl: string,
  recommendedCredentialMode: string | undefined,
): Promise<McpOauthRegistrationPreview | null> {
  if (recommendedCredentialMode !== "per_user_oauth") return null
  try {
    return await previewMcpOauthRegistration({ tenantId, serverUrl })
  } catch {
    return null
  }
}

export const POST: RequestHandler = async ({ request }) => {
  let auth: AuthContext | undefined

  try {
    auth = await requireRole(request, "manage_ai")
    if (auth.session) {
      validateCsrf(request, auth.session)
    }

    const body = await parseBody(request, testMcpServerSchema)
    const target =
      "serverId" in body
        ? await resolveStoredTarget(body.serverId, auth.tenantId)
        : {
            type: body.type,
            url: body.url,
            headers: normalizeMcpHeaders(body.headers ?? {}),
            credentialSupplied: hasAuthorizationHeader(normalizeMcpHeaders(body.headers ?? {})),
          }

    const result = await testMcpServerConnection(target)

    logger.info("MCP connection test completed", {
      mode: "serverId" in body ? "stored" : "adhoc",
      ...("serverId" in body ? { serverId: body.serverId } : {}),
      outcome: result.status,
      reachable: result.reachable,
      ...(result.httpStatus === undefined ? {} : { httpStatus: result.httpStatus }),
    })

    const oauthRegistration = await describeOauthRegistration(
      auth.tenantId,
      target.url,
      result.recommendedCredentialMode,
    )

    await recordConsoleChange(auth, request, 200, {
      fields: [],
      details: {
        mode: "serverId" in body ? "stored" : "adhoc",
        serverId: "serverId" in body ? body.serverId : undefined,
        outcome: result.status,
      },
    })

    return Response.json({ data: oauthRegistration ? { ...result, oauthRegistration } : result }, { headers: NO_STORE })
  } catch (error) {
    const response = handleError(error)
    if (auth) {
      await recordConsoleChange(auth, request, response.status, { fields: [], details: { outcome: "rejected" } })
    }
    return response
  }
}
