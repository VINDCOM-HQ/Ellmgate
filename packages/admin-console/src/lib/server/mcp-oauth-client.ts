import { eq } from "drizzle-orm"
import { z } from "zod"
import { db } from "#db"
import { mcpOauthClientTable, mcpServerTable } from "#schema"
import type { McpClientRegistrationMode } from "#schema"
import { ApiError } from "./api-utils"
import { encryptTenantField, readTenantField } from "./secret-fields"

const MAX_CLIENT_SECRET_LENGTH = 4096
const MAX_REGISTRATION_ACCESS_TOKEN_LENGTH = 4096

const McpOauthClientSecretSchema = z.object({
  clientSecret: z.string().min(1).max(MAX_CLIENT_SECRET_LENGTH),
})

const McpOauthRegistrationAccessTokenSchema = z.object({
  registrationAccessToken: z.string().min(1).max(MAX_REGISTRATION_ACCESS_TOKEN_LENGTH),
})

export type McpOauthClientSecret = z.infer<typeof McpOauthClientSecretSchema>

export async function sealMcpOauthClientSecret(clientSecret: string, tenantId: string): Promise<string> {
  const parsed = McpOauthClientSecretSchema.safeParse({ clientSecret })
  if (!parsed.success) {
    throw new ApiError(400, "The OAuth client secret is missing or too long", "mcp_oauth_client_incomplete")
  }
  return encryptTenantField(parsed.data, tenantId, "mcp_oauth_client.client_secret")
}

export async function openMcpOauthClientSecret(
  ciphertext: string | null | undefined,
  tenantId: string,
): Promise<string | null> {
  if (!ciphertext) return null
  try {
    const stored = await readTenantField<unknown>(ciphertext, tenantId, null, "mcp_oauth_client.client_secret")
    const parsed = McpOauthClientSecretSchema.safeParse(stored)
    return parsed.success ? parsed.data.clientSecret : null
  } catch {
    return null
  }
}

export async function sealMcpOauthRegistrationAccessToken(
  registrationAccessToken: string,
  tenantId: string,
): Promise<string> {
  const parsed = McpOauthRegistrationAccessTokenSchema.safeParse({ registrationAccessToken })
  if (!parsed.success) {
    throw new ApiError(400, "The registration access token is missing or too long", "mcp_oauth_client_incomplete")
  }
  return encryptTenantField(parsed.data, tenantId, "mcp_oauth_client.registration_access_token")
}

export async function openMcpOauthRegistrationAccessToken(
  ciphertext: string | null | undefined,
  tenantId: string,
): Promise<string | null> {
  if (!ciphertext) return null
  try {
    const stored = await readTenantField<unknown>(
      ciphertext,
      tenantId,
      null,
      "mcp_oauth_client.registration_access_token",
    )
    const parsed = McpOauthRegistrationAccessTokenSchema.safeParse(stored)
    return parsed.success ? parsed.data.registrationAccessToken : null
  } catch {
    return null
  }
}

export interface McpOauthClientIdentityRow {
  readonly registrationMode?: string | null
  readonly clientId?: string | null
  readonly cimdDocumentUrl?: string | null
  readonly enabled?: boolean | null
}

export interface McpOauthClientSummary {
  readonly id: string
  readonly label: string
  readonly issuer: string
  readonly registrationMode: string
  readonly enabled: boolean
  readonly usable: boolean
  readonly registered: boolean
}

function normaliseRegistrationMode(mode: string | null | undefined): McpClientRegistrationMode {
  return mode === "dcr" || mode === "cimd" ? mode : "pre_registered"
}

function isFilled(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0
}

export function isMcpOauthClientUsable(client: McpOauthClientIdentityRow): boolean {
  if (client.enabled === false) return false
  switch (normaliseRegistrationMode(client.registrationMode)) {
    case "dcr":
      return true
    case "cimd":
      return isFilled(client.cimdDocumentUrl)
    default:
      return isFilled(client.clientId)
  }
}

export function isMcpOauthClientRegistered(client: McpOauthClientIdentityRow): boolean {
  return isFilled(client.clientId)
}

export function summariseMcpOauthClient(
  client: McpOauthClientIdentityRow & { id: string; label: string; issuer: string },
): McpOauthClientSummary {
  return {
    id: client.id,
    label: client.label,
    issuer: client.issuer,
    registrationMode: normaliseRegistrationMode(client.registrationMode),
    enabled: client.enabled !== false,
    usable: isMcpOauthClientUsable(client),
    registered: isMcpOauthClientRegistered(client),
  }
}

export async function assertUsableOauthClient(oauthClientId: string, tenantId: string): Promise<void> {
  const rows = await db().select().from(mcpOauthClientTable).where(eq(mcpOauthClientTable.tenantId, tenantId))
  const client = rows.find((row) => row.id === oauthClientId && row.tenantId === tenantId)
  if (!client) throw new ApiError(404, "OAuth client not found")
  if (!client.enabled) {
    throw new ApiError(422, "The linked OAuth client is disabled", "mcp_oauth_client_incomplete")
  }
  if (isMcpOauthClientUsable(client)) return
  const message =
    normaliseRegistrationMode(client.registrationMode) === "cimd"
      ? "The linked OAuth client has no client metadata document URL for the authorisation server to fetch"
      : "The linked OAuth client has no client id; paste the one issued by the provider"
  throw new ApiError(422, message, "mcp_oauth_client_incomplete")
}

export function assertOauthClientPresentForPerUser(credentialMode: string, oauthClientId: string | null): void {
  if (credentialMode !== "per_user_oauth") return
  if (oauthClientId) return
  throw new ApiError(
    422,
    "A per_user_oauth server needs an OAuth client, and this deployment could not register one automatically",
    "mcp_oauth_client_required",
  )
}

export async function assertServerIdentityAvailable(
  tenantId: string,
  identity: { name?: string; slug?: string; excludeId?: string },
): Promise<void> {
  const rows = await db()
    .select({ id: mcpServerTable.id, name: mcpServerTable.name, slug: mcpServerTable.slug })
    .from(mcpServerTable)
    .where(eq(mcpServerTable.tenantId, tenantId))
  const others = rows.filter((row) => row.id !== identity.excludeId)
  if (identity.name && others.some((row) => row.name === identity.name)) {
    throw new ApiError(409, "An MCP server with that name already exists")
  }
  if (identity.slug && others.some((row) => row.slug === identity.slug)) {
    throw new ApiError(409, "An MCP server with that slug already exists")
  }
}
