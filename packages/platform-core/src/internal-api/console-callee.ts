import z from "zod"
import { InternalRoute } from "./route"
import { HouseTimestamp } from "../schemas/house-timestamp"

export namespace ConsoleCalleeApi {
  const count = z.number().int().nonnegative()

  export const SESSION_MESSAGES_DEFAULT_LIMIT = 100
  export const SESSION_MESSAGES_MAX_LIMIT = 500

  export const SessionMessageAttachment = z.strictObject({
    id: z.string(),
    filename: z.string(),
    mime: z.string(),
    sizeBytes: count,
  })
  export const SessionMessage = z.strictObject({
    id: z.string(),
    parentId: z.string().nullable(),
    role: z.string(),
    content: z.string(),
    modelId: z.string().nullable(),
    providerId: z.string().nullable(),
    tokensPrompt: count,
    tokensCompletion: count,
    createdAt: HouseTimestamp.Schema,
    attachments: z.array(SessionMessageAttachment),
  })
  export type SessionMessage = z.infer<typeof SessionMessage>
  export const SessionMessagesQuery = z.strictObject({
    cursor: z
      .string()
      .min(1)
      .max(256)
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional(),
    limit: z.coerce.number().int().min(1).max(SESSION_MESSAGES_MAX_LIMIT).default(SESSION_MESSAGES_DEFAULT_LIMIT),
  })
  export type SessionMessagesQuery = z.infer<typeof SessionMessagesQuery>
  export const SessionMessagesResponse = z.strictObject({
    data: z.array(SessionMessage),
    nextCursor: z.string().min(1).nullable(),
  })
  export type SessionMessagesResponse = z.infer<typeof SessionMessagesResponse>

  export const McpCredentialPurgeRequest = z.strictObject({
    serverName: z.string().min(1).max(255).optional(),
    actor: z.string().min(1).max(256).optional(),
  })
  export const UpstreamRevocationReason = z.enum([
    "no_stored_credentials",
    "server_name_absent",
    "client_unavailable",
    "discovery_refused",
    "no_revocation_endpoint",
  ])
  export type UpstreamRevocationReason = z.infer<typeof UpstreamRevocationReason>
  export const UpstreamRevocation = z.strictObject({
    outcome: z.enum(["succeeded", "failed", "not_attempted"]),
    reason: UpstreamRevocationReason.nullable(),
    tokensRevoked: count,
    tokensFailed: count,
  })
  export const McpCredentialPurge = z.strictObject({
    mcpServerId: z.string().min(1),
    credentialsPurged: count,
    principalsAffected: count,
    upstreamRevocation: UpstreamRevocation,
  })
  export const McpCredentialPurgeResponse = z.strictObject({ data: McpCredentialPurge })

  export const SEARCH_HEALTH_CATEGORIES = ["general", "news", "it", "science"] as const
  export const WebSearchHealthReason = z.enum([
    "not_configured",
    "unreachable",
    "client_unavailable",
    "no_general_engines",
    "general_engines_unresponsive",
    "some_engines_failing",
  ])
  export type WebSearchHealthReason = z.infer<typeof WebSearchHealthReason>
  export const CategoryHealth = z.strictObject({
    enabled: z.array(z.string().max(128)).max(200),
    recentlyUnresponsive: z.array(z.string().max(128)).max(200),
  })
  export const WebSearchHealth = z.strictObject({
    status: z.enum(["ok", "degraded", "down", "not_configured"]),
    checkedAt: HouseTimestamp.Schema,
    categories: z.partialRecord(z.enum(SEARCH_HEALTH_CATEGORIES), CategoryHealth),
    reason: WebSearchHealthReason.optional(),
  })
  export type WebSearchHealth = z.infer<typeof WebSearchHealth>
  export const WebSearchHealthResponse = z.strictObject({ data: WebSearchHealth })

  export const OllamaConnectionCheckRequest = z.strictObject({ modelId: z.string().min(1).max(255) })
  export const OllamaConnectionCheckResponse = z.strictObject({
    data: z.strictObject({ status: z.enum(["reachable", "unavailable"]) }),
  })

  const url = z.string().min(1).max(2048)
  const names = z.array(z.string().max(2048)).max(128)
  export const McpAuthorizationDiscoveryRequest = z.strictObject({
    mcpServerUrl: url,
    resourceMetadataUrl: url.optional(),
  })
  export const McpMetadataSource = z.enum([
    "oauth_authorization_server",
    "openid_configuration",
    "openid_configuration_appended",
  ])
  export const McpProtectedResource = z.strictObject({
    resource: z.string().max(2048),
    authorizationServers: names,
    scopesSupported: names,
    metadataUrl: url,
    pointerRejected: z.boolean(),
    document: z.record(z.string(), z.unknown()),
  })
  export const McpAuthorizationServer = z.strictObject({
    issuer: url,
    authorizationEndpoint: url,
    tokenEndpoint: url,
    revocationEndpoint: url.nullable(),
    registrationEndpoint: url.nullable(),
    serviceDocumentation: z.string().max(2048).nullable(),
    jwksUri: z.string().max(2048).nullable(),
    scopesSupported: names,
    codeChallengeMethodsSupported: names,
    issuerParameterSupported: z.boolean(),
    cimdSupported: z.boolean(),
    idJagProfileSupported: z.boolean(),
    metadataSource: McpMetadataSource,
    metadataUrl: url,
    document: z.record(z.string(), z.unknown()),
  })
  export const McpAuthorizationDiscovery = z.strictObject({
    protectedResource: McpProtectedResource,
    authorizationServer: McpAuthorizationServer,
  })
  export type McpAuthorizationDiscovery = z.infer<typeof McpAuthorizationDiscovery>
  export const McpAuthorizationDiscoveryResponse = z.strictObject({ data: McpAuthorizationDiscovery })
  export type McpAuthorizationDiscoveryResponse = z.infer<typeof McpAuthorizationDiscoveryResponse>

  const console = (id: string, rest: Omit<InternalRoute.DefinitionInput, "id" | "caller" | "callee">) =>
    InternalRoute.define({ id: `console.${id}`, caller: "console", callee: "gateway", ...rest })

  export const routes = [
    console("users.sessions.messages", {
      method: "GET",
      path: "/internal/v1/console/users/{userId}/sessions/{sessionId}/messages",
      query: SessionMessagesQuery,
      response: SessionMessagesResponse,
      responseKind: "json",
      paged: true,
    }),
    console("mcpServers.credentialPurges", {
      method: "POST",
      path: "/internal/v1/console/mcp-servers/{mcpServerId}/credential-purges",
      request: McpCredentialPurgeRequest,
      response: McpCredentialPurgeResponse,
      responseKind: "json",
    }),
    console("mcpAuthorizationDiscoveries.create", {
      method: "POST",
      path: "/internal/v1/console/mcp-authorization-discoveries",
      request: McpAuthorizationDiscoveryRequest,
      response: McpAuthorizationDiscoveryResponse,
      responseKind: "json",
    }),
    console("ollama.connectionCheck", {
      method: "POST",
      path: "/internal/v1/console/ollama/connection-check",
      request: OllamaConnectionCheckRequest,
      response: OllamaConnectionCheckResponse,
      responseKind: "json",
    }),
    console("webSearch.health", {
      method: "GET",
      path: "/internal/v1/console/web-search/health",
      response: WebSearchHealthResponse,
      responseKind: "json",
    }),
  ] as const
}
