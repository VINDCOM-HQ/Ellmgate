import { asc, eq } from "drizzle-orm"
import { z } from "zod"
import { db } from "#db"
import { mcpClientRegistrationModes, mcpOauthClientTable } from "#schema"
import { requireRole, validateCsrf } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { ApiError, createdResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { sealMcpOauthClientSecret, summariseMcpOauthClient } from "#lib/server/mcp-oauth-client.ts"
import { isPubliclyReachableHttpsUrl, resolveGatewayOauthRedirectUri } from "#lib/server/mcp-oauth-client-provision.ts"
import { resolveObserverUserId } from "#lib/server/mcp-discovery-store.ts"
import type { RequestHandler } from "./$types"
import { createdOnce } from "#lib/server/created-once.ts"

const NO_STORE = { "Cache-Control": "no-store" }

const MAX_URL_LENGTH = 2048
const MAX_CLIENT_SECRET_LENGTH = 4096
const MAX_SCOPES = 64
const MAX_SCOPE_LENGTH = 128

const PRINTABLE_NO_SPACE = /^[\x21-\x7e]+$/
const NO_CONTROL_CHARACTERS = /^[^\x00-\x1f\x7f]+$/

const CONFIDENTIAL_AUTH_METHODS = ["client_secret_post", "client_secret_basic"] as const
const PUBLIC_AUTH_METHOD = "none"

const httpsUrlField = z
  .string()
  .min(1)
  .max(MAX_URL_LENGTH)
  .regex(PRINTABLE_NO_SPACE, "must contain no spaces or control characters")
  .refine((value) => {
    try {
      return new URL(value).protocol === "https:"
    } catch {
      return false
    }
  }, "must be an https URL")

const McpOauthClientCreate = z
  .strictObject({
    label: z.string().min(1).max(128).regex(NO_CONTROL_CHARACTERS, "must contain no control characters"),
    issuer: httpsUrlField,
    registrationMode: z.enum(mcpClientRegistrationModes).default("pre_registered"),
    clientId: z.string().min(1).max(MAX_URL_LENGTH).regex(PRINTABLE_NO_SPACE, "must be a bare client id").optional(),
    clientSecret: z
      .string()
      .min(1)
      .max(MAX_CLIENT_SECRET_LENGTH)
      .regex(NO_CONTROL_CHARACTERS, "must contain no control characters")
      .optional(),
    tokenEndpointAuthMethod: z.enum([...CONFIDENTIAL_AUTH_METHODS, PUBLIC_AUTH_METHOD]).optional(),
    cimdDocumentUrl: httpsUrlField.optional(),
    defaultScopes: z
      .array(z.string().min(1).max(MAX_SCOPE_LENGTH).regex(PRINTABLE_NO_SPACE, "must be a bare scope"))
      .max(MAX_SCOPES)
      .default([]),
    supportsRefreshToken: z.boolean().default(true),
    enabled: z.boolean().default(true),
  })
  .superRefine((value, ctx) => {
    const reject = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message })

    if (value.registrationMode === "pre_registered") {
      if (!value.clientId) reject("clientId", "a pre-registered client needs the client id the provider issued")
      if (value.cimdDocumentUrl) reject("cimdDocumentUrl", "only a cimd client has a metadata document")
      const authMethod = value.tokenEndpointAuthMethod ?? CONFIDENTIAL_AUTH_METHODS[0]
      if (authMethod !== PUBLIC_AUTH_METHOD && !value.clientSecret) {
        reject("clientSecret", "a confidential client needs its secret, or declare tokenEndpointAuthMethod none")
      }
      if (authMethod === PUBLIC_AUTH_METHOD && value.clientSecret) {
        reject("clientSecret", "a public client holds no secret")
      }
      return
    }

    if (value.clientId) reject("clientId", "this registration mode derives its client id, it is not pasted")
    if (value.clientSecret) reject("clientSecret", "this registration mode holds no client secret")
    if (value.tokenEndpointAuthMethod && value.tokenEndpointAuthMethod !== PUBLIC_AUTH_METHOD) {
      reject("tokenEndpointAuthMethod", "this registration mode authenticates with none")
    }

    if (value.registrationMode === "cimd") {
      if (!value.cimdDocumentUrl) {
        reject("cimdDocumentUrl", "a cimd client needs the metadata document URL it is identified by")
      } else if (!isPubliclyReachableHttpsUrl(value.cimdDocumentUrl)) {
        reject("cimdDocumentUrl", "the authorisation server must be able to fetch this document over public https")
      }
      return
    }

    if (value.cimdDocumentUrl) reject("cimdDocumentUrl", "only a cimd client has a metadata document")
  })

type McpOauthClientCreate = z.infer<typeof McpOauthClientCreate>

const CLIENT_SUMMARY_COLUMNS = {
  id: mcpOauthClientTable.id,
  tenantId: mcpOauthClientTable.tenantId,
  label: mcpOauthClientTable.label,
  issuer: mcpOauthClientTable.issuer,
  registrationMode: mcpOauthClientTable.registrationMode,
  clientId: mcpOauthClientTable.clientId,
  cimdDocumentUrl: mcpOauthClientTable.cimdDocumentUrl,
  enabled: mcpOauthClientTable.enabled,
}

function identityColumns(body: McpOauthClientCreate): {
  clientId: string
  cimdDocumentUrl: string | null
  tokenEndpointAuthMethod: string
} {
  if (body.registrationMode === "cimd") {
    const documentUrl = body.cimdDocumentUrl ?? ""
    return { clientId: documentUrl, cimdDocumentUrl: documentUrl, tokenEndpointAuthMethod: PUBLIC_AUTH_METHOD }
  }
  if (body.registrationMode === "dcr") {
    return { clientId: "", cimdDocumentUrl: null, tokenEndpointAuthMethod: PUBLIC_AUTH_METHOD }
  }
  return {
    clientId: body.clientId ?? "",
    cimdDocumentUrl: null,
    tokenEndpointAuthMethod: body.tokenEndpointAuthMethod ?? CONFIDENTIAL_AUTH_METHODS[0],
  }
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])

    const rows = await db()
      .select(CLIENT_SUMMARY_COLUMNS)
      .from(mcpOauthClientTable)
      .where(eq(mcpOauthClientTable.tenantId, auth.tenantId))
      .orderBy(asc(mcpOauthClientTable.label))

    const data = rows.filter((row) => row.tenantId === auth.tenantId).map(summariseMcpOauthClient)

    return Response.json({ data }, { headers: NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    if (auth.session) validateCsrf(request, auth.session)
    const body = await parseBody(request, McpOauthClientCreate)
    return await createdOnce("mcp-oauth-clients", request, auth, body, async () => {
      const existing = await db()
        .select(CLIENT_SUMMARY_COLUMNS)
        .from(mcpOauthClientTable)
        .where(eq(mcpOauthClientTable.tenantId, auth.tenantId))
      if (existing.some((row) => row.tenantId === auth.tenantId && row.label === body.label)) {
        throw new ApiError(409, "An OAuth application with that label already exists")
      }

      const identity = identityColumns(body)
      const clientSecretEnc = body.clientSecret
        ? await sealMcpOauthClientSecret(body.clientSecret, auth.tenantId)
        : null

      const [created] = await db()
        .insert(mcpOauthClientTable)
        .values({
          tenantId: auth.tenantId,
          label: body.label,
          issuer: body.issuer,
          registrationMode: body.registrationMode,
          clientId: identity.clientId,
          clientSecretEnc,
          ...(clientSecretEnc ? { clientSecretUpdatedAt: new Date() } : {}),
          tokenEndpointAuthMethod: identity.tokenEndpointAuthMethod,
          cimdDocumentUrl: identity.cimdDocumentUrl,
          redirectUri: resolveGatewayOauthRedirectUri(),
          defaultScopes: body.defaultScopes,
          supportsRefreshToken: body.supportsRefreshToken,
          enabled: body.enabled,
          createdBy: await resolveObserverUserId(auth),
        })
        .returning()

      if (!created) throw new ApiError(500, "The OAuth application could not be created")

      await recordConsoleChange(auth, request, 201, {
        resourceId: created.id,
        before: null,
        after: created,
        details: {
          operation: "mcp.oauth_client.create",
          registrationMode: body.registrationMode,
          clientSecretStored: clientSecretEnc !== null,
        },
      })

      return createdResponse(request, created.id, { data: summariseMcpOauthClient(created) }, NO_STORE)
    })
  } catch (e) {
    return handleError(e)
  }
}
