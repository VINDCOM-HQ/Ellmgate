import { eq } from "drizzle-orm"
import { UrlValidation } from "@vindcom/platform-core/security/url-validation"
import { db } from "#db"
import { env } from "#runtime-env"
import { mcpOauthClientTable } from "#schema"
import type { McpClientRegistrationMode } from "#schema"
import { readMcpProviderDocumentationUrl } from "#lib/mcp-provider-documentation.ts"
import { ApiError } from "./api-utils"
import { gatewayUrlSchema } from "./gateway-url-config"
import { discoverMcpAuthorization, type McpAuthorizationDiscoveryError } from "./mcp-discovery-metadata"
import {
  isMcpOauthClientUsable,
  sealMcpOauthClientSecret,
  sealMcpOauthRegistrationAccessToken,
  type McpOauthClientIdentityRow,
} from "./mcp-oauth-client"
import {
  isPermittedOutboundHttpsUrl,
  registerMcpDynamicClient,
  type McpDynamicClientRegistration,
  type McpDynamicRegistrationFailure,
} from "./mcp-oauth-dynamic-registration"

export const MCP_OAUTH_CALLBACK_PATH = "/mcp/oauth/callback"
export const MCP_OAUTH_MANUAL_REQUIRED_CODE = "mcp_oauth_client_manual_required"
export const MCP_OAUTH_PKCE_UNSUPPORTED_CODE = "mcp_oauth_client_pkce_unsupported"
export const MCP_OAUTH_DISCOVERY_UNAVAILABLE_CODE = "mcp_oauth_discovery_unavailable"

const REQUIRED_CODE_CHALLENGE_METHOD = "S256"
const MAX_LABEL_LENGTH = 128
const MAX_LABEL_ATTEMPTS = 64
const MAX_DEFAULT_SCOPES = 64
const DISCOVERY_RETRY_AFTER_SECONDS = 30

const UNAVAILABLE_DISCOVERY_ERRORS: ReadonlySet<McpAuthorizationDiscoveryError> = new Set([
  "gateway_not_configured",
  "gateway_unavailable",
  "invalid_response",
])

const DISCOVERY_UNAVAILABLE_MESSAGE =
  "The Gateway could not be asked for this server's OAuth authorisation server, so per-user OAuth cannot be set up yet. Check that the Gateway is configured and reachable, then save again."

function discoveryUnavailable(): ApiError {
  return new ApiError(503, DISCOVERY_UNAVAILABLE_MESSAGE, MCP_OAUTH_DISCOVERY_UNAVAILABLE_CODE, {
    retryAfterSeconds: DISCOVERY_RETRY_AFTER_SECONDS,
  })
}

export function resolveGatewayOauthRedirectUri(): string {
  return UrlValidation.joinUrl(gatewayUrlSchema.parse(env().GATEWAY_URL), MCP_OAUTH_CALLBACK_PATH)
}

export function isPubliclyReachableHttpsUrl(url: string | null | undefined): boolean {
  return isPermittedOutboundHttpsUrl(url)
}

export type McpOauthManualReason = "discovery_failed" | "no_registration_path"

export type McpOauthRegistrationDecision =
  | {
      readonly approach: "pre_registered"
      readonly oauthClientId: string
      readonly registrationMode: McpClientRegistrationMode
    }
  | { readonly approach: "cimd"; readonly cimdDocumentUrl: string }
  | { readonly approach: "dcr" }
  | { readonly approach: "manual_required"; readonly reason: McpOauthManualReason }
  | { readonly approach: "pkce_unsupported" }

export interface McpOauthRegistrationInput {
  readonly issuer: string | null
  readonly codeChallengeMethodsSupported: readonly string[]
  readonly registrationEndpoint: string | null
  readonly cimdSupported: boolean
  readonly cimdDocumentUrl?: string | null
  readonly existingClients: readonly (McpOauthClientIdentityRow & { id: string; issuer: string })[]
}

export function selectMcpOauthRegistration(input: McpOauthRegistrationInput): McpOauthRegistrationDecision {
  if (!input.issuer) return { approach: "manual_required", reason: "discovery_failed" }

  if (!input.codeChallengeMethodsSupported.includes(REQUIRED_CODE_CHALLENGE_METHOD)) {
    return { approach: "pkce_unsupported" }
  }

  const reusable = input.existingClients.find(
    (client) => client.issuer === input.issuer && isMcpOauthClientUsable(client),
  )
  if (reusable) {
    return {
      approach: "pre_registered",
      oauthClientId: reusable.id,
      registrationMode:
        reusable.registrationMode === "dcr" || reusable.registrationMode === "cimd"
          ? reusable.registrationMode
          : "pre_registered",
    }
  }

  if (input.cimdSupported && isPubliclyReachableHttpsUrl(input.cimdDocumentUrl)) {
    return { approach: "cimd", cimdDocumentUrl: (input.cimdDocumentUrl ?? "").trim() }
  }

  if (input.registrationEndpoint) return { approach: "dcr" }

  return { approach: "manual_required", reason: "no_registration_path" }
}

function issuerHost(issuer: string): string {
  try {
    return new URL(issuer).host
  } catch {
    return issuer
  }
}

export function deriveMcpOauthClientLabel(
  preferredLabel: string,
  issuer: string,
  takenLabels: readonly string[],
): string {
  const taken = new Set(takenLabels)
  const preferred = preferredLabel.trim().slice(0, MAX_LABEL_LENGTH)
  if (preferred.length > 0 && !taken.has(preferred)) return preferred

  const base = issuerHost(issuer).slice(0, MAX_LABEL_LENGTH)
  if (base.length > 0 && !taken.has(base)) return base

  const stem = (preferred.length > 0 ? preferred : base) || "oauth application"
  for (let suffix = 2; suffix <= MAX_LABEL_ATTEMPTS; suffix += 1) {
    const marker = ` (${suffix})`
    const candidate = `${stem.slice(0, MAX_LABEL_LENGTH - marker.length)}${marker}`
    if (!taken.has(candidate)) return candidate
  }
  return `${stem.slice(0, MAX_LABEL_LENGTH - 37)} ${crypto.randomUUID()}`
}

export interface McpOauthProvisionRequest {
  readonly tenantId: string
  readonly serverUrl: string
  readonly label: string
  readonly createdBy: string | null
}

export type McpOauthClientRegistrationOutcome = "registered" | "deferred" | "not_required"

export type McpOauthProvisionResult =
  | {
      readonly status: "linked"
      readonly oauthClientId: string
      readonly issuer: string
      readonly registrationMode: McpClientRegistrationMode
      readonly created: boolean
      readonly defaultScopes: readonly string[]
      readonly registration: McpOauthClientRegistrationOutcome
      readonly registrationFailure: McpDynamicRegistrationFailure | null
    }
  | { readonly status: "manual_required"; readonly reason: McpOauthManualReason; readonly message: string }
  | { readonly status: "pkce_unsupported"; readonly issuer: string; readonly message: string }

const MANUAL_REQUIRED_MESSAGES: Record<McpOauthManualReason, string> = {
  discovery_failed:
    "This endpoint advertises no OAuth authorisation server, so no client could be registered for it. Register an OAuth application with the provider and add it under OAuth applications, then link it to this server.",
  no_registration_path:
    "The authorisation server offers neither dynamic client registration nor client ID metadata documents. Register an OAuth application with the provider and add it under OAuth applications, then link it to this server.",
}

const PKCE_UNSUPPORTED_MESSAGE =
  "The authorisation server advertises no PKCE code challenge method, so no client registered against it could ever complete an authorisation. Ask the provider to advertise S256 in code_challenge_methods_supported."

async function loadTenantOauthClients(tenantId: string) {
  const rows = await db()
    .select({
      id: mcpOauthClientTable.id,
      tenantId: mcpOauthClientTable.tenantId,
      label: mcpOauthClientTable.label,
      issuer: mcpOauthClientTable.issuer,
      registrationMode: mcpOauthClientTable.registrationMode,
      clientId: mcpOauthClientTable.clientId,
      cimdDocumentUrl: mcpOauthClientTable.cimdDocumentUrl,
      enabled: mcpOauthClientTable.enabled,
    })
    .from(mcpOauthClientTable)
    .where(eq(mcpOauthClientTable.tenantId, tenantId))
  return rows.filter((row) => row.tenantId === tenantId)
}

function selectDefaultScopes(
  resourceScopes: readonly string[] | undefined,
  authorizationServerScopes: readonly string[] | undefined,
): string[] {
  const preferred = resourceScopes && resourceScopes.length > 0 ? resourceScopes : (authorizationServerScopes ?? [])
  return [...preferred].slice(0, MAX_DEFAULT_SCOPES)
}

async function resolveRegistration(tenantId: string, serverUrl: string) {
  const discovery = await discoverMcpAuthorization({ mcpUrl: serverUrl })
  if (discovery.error && UNAVAILABLE_DISCOVERY_ERRORS.has(discovery.error)) throw discoveryUnavailable()
  const metadata = discovery.authorizationServer
  const existingClients = await loadTenantOauthClients(tenantId)
  const decision = selectMcpOauthRegistration({
    issuer: metadata?.issuer ?? null,
    codeChallengeMethodsSupported: metadata?.codeChallengeMethodsSupported ?? [],
    registrationEndpoint: metadata?.registrationEndpoint ?? null,
    cimdSupported: metadata?.cimdSupported === true,
    cimdDocumentUrl: null,
    existingClients,
  })
  return { discovery, metadata, existingClients, decision }
}

export interface McpOauthRegistrationPreview {
  readonly issuer: string | null
  readonly approach: McpOauthRegistrationDecision["approach"]
  readonly registrationMode: McpClientRegistrationMode | null
  readonly manualReason: McpOauthManualReason | null
  readonly providerDocumentationUrl?: string
}

export async function previewMcpOauthRegistration(input: {
  tenantId: string
  serverUrl: string
}): Promise<McpOauthRegistrationPreview> {
  const { metadata, decision } = await resolveRegistration(input.tenantId, input.serverUrl)
  const issuer = metadata?.issuer ?? null

  if (decision.approach === "manual_required") {
    const providerDocumentationUrl = readMcpProviderDocumentationUrl(metadata?.serviceDocumentation)
    return {
      issuer,
      approach: "manual_required",
      registrationMode: null,
      manualReason: decision.reason,
      ...(providerDocumentationUrl ? { providerDocumentationUrl } : {}),
    }
  }
  if (decision.approach === "pkce_unsupported") {
    return { issuer, approach: "pkce_unsupported", registrationMode: null, manualReason: null }
  }
  if (decision.approach === "pre_registered") {
    return { issuer, approach: "pre_registered", registrationMode: decision.registrationMode, manualReason: null }
  }
  return { issuer, approach: decision.approach, registrationMode: decision.approach, manualReason: null }
}

interface DynamicIdentityColumns {
  readonly clientSecretEnc: string | null
  readonly clientSecretUpdatedAt?: Date
  readonly registrationAccessTokenEnc: string | null
  readonly registrationClientUri: string | null
}

async function buildDynamicIdentityColumns(
  issued: McpDynamicClientRegistration | null,
  tenantId: string,
): Promise<DynamicIdentityColumns> {
  const unmanaged = { registrationAccessTokenEnc: null, registrationClientUri: null }
  if (!issued) return { clientSecretEnc: null, ...unmanaged }

  const clientSecretEnc = issued.clientSecret ? await sealMcpOauthClientSecret(issued.clientSecret, tenantId) : null
  const secretColumns = { clientSecretEnc, ...(clientSecretEnc ? { clientSecretUpdatedAt: new Date() } : {}) }

  const { registrationClientUri, registrationAccessToken } = issued
  if (registrationClientUri === null || registrationAccessToken === null) {
    return { ...secretColumns, ...unmanaged }
  }

  return {
    ...secretColumns,
    registrationAccessTokenEnc: await sealMcpOauthRegistrationAccessToken(registrationAccessToken, tenantId),
    registrationClientUri,
  }
}

export async function provisionMcpOauthClient(request: McpOauthProvisionRequest): Promise<McpOauthProvisionResult> {
  const { discovery, metadata, existingClients, decision } = await resolveRegistration(
    request.tenantId,
    request.serverUrl,
  )

  if (decision.approach === "manual_required") {
    return { status: "manual_required", reason: decision.reason, message: MANUAL_REQUIRED_MESSAGES[decision.reason] }
  }

  if (decision.approach === "pkce_unsupported") {
    return { status: "pkce_unsupported", issuer: metadata?.issuer ?? "", message: PKCE_UNSUPPORTED_MESSAGE }
  }

  const issuer = metadata?.issuer ?? ""
  const defaultScopes = selectDefaultScopes(discovery.prm?.scopesSupported, metadata?.scopesSupported)

  if (decision.approach === "pre_registered") {
    return {
      status: "linked",
      oauthClientId: decision.oauthClientId,
      issuer,
      registrationMode: decision.registrationMode,
      created: false,
      defaultScopes,
      registration: "not_required",
      registrationFailure: null,
    }
  }

  const cimdDocumentUrl = decision.approach === "cimd" ? decision.cimdDocumentUrl : null
  const redirectUri = resolveGatewayOauthRedirectUri()
  const label = deriveMcpOauthClientLabel(
    request.label,
    issuer,
    existingClients.map((client) => client.label),
  )

  const dynamic =
    decision.approach === "dcr"
      ? await registerMcpDynamicClient({
          registrationEndpoint: metadata?.registrationEndpoint ?? "",
          redirectUri,
          scopes: defaultScopes,
          label,
        })
      : null

  const issued = dynamic?.status === "registered" ? dynamic.registration : null
  const identityColumns = await buildDynamicIdentityColumns(issued, request.tenantId)

  const [created] = await db()
    .insert(mcpOauthClientTable)
    .values({
      tenantId: request.tenantId,
      label,
      issuer,
      registrationMode: decision.approach,
      clientId: issued?.clientId ?? cimdDocumentUrl ?? "",
      tokenEndpointAuthMethod: issued?.tokenEndpointAuthMethod ?? "none",
      ...identityColumns,
      cimdDocumentUrl,
      redirectUri,
      defaultScopes,
      supportsRefreshToken: true,
      supportsIdJag: metadata?.idJagProfileSupported === true,
      enabled: true,
      createdBy: request.createdBy,
    })
    .returning()

  if (!created) {
    throw new ApiError(500, "The OAuth client could not be registered for this server")
  }

  const registration: McpOauthClientRegistrationOutcome =
    dynamic === null ? "not_required" : dynamic.status === "registered" ? "registered" : "deferred"

  return {
    status: "linked",
    oauthClientId: created.id,
    issuer,
    registrationMode: decision.approach,
    created: true,
    defaultScopes,
    registration,
    registrationFailure: dynamic !== null && dynamic.status === "failed" ? dynamic.failure : null,
  }
}

export interface McpOauthEnsureRequest {
  readonly tenantId: string
  readonly credentialMode: string
  readonly oauthClientId: string | null
  readonly serverUrl: string | null
  readonly label: string
  readonly resolveCreatedBy: () => Promise<string | null>
}

export interface McpOauthEnsureOutcome {
  readonly oauthClientId: string | null
  readonly registration: McpOauthClientRegistrationOutcome
  readonly registrationFailure: McpDynamicRegistrationFailure | null
}

function alreadyLinked(oauthClientId: string | null): McpOauthEnsureOutcome {
  return { oauthClientId, registration: "not_required", registrationFailure: null }
}

export interface McpOauthRegistrationState {
  readonly status: McpOauthClientRegistrationOutcome
  readonly failure: McpDynamicRegistrationFailure | null
}

export function oauthRegistrationOf(outcome: McpOauthEnsureOutcome): McpOauthRegistrationState {
  return {
    status: outcome.registration,
    failure: outcome.registration === "deferred" ? outcome.registrationFailure : null,
  }
}

export async function ensureOauthClientForPerUser(request: McpOauthEnsureRequest): Promise<McpOauthEnsureOutcome> {
  if (request.credentialMode !== "per_user_oauth") return alreadyLinked(request.oauthClientId)
  if (request.oauthClientId) return alreadyLinked(request.oauthClientId)

  const serverUrl = request.serverUrl?.trim() ?? ""
  if (serverUrl.length === 0) {
    throw new ApiError(
      422,
      "Per-user OAuth needs the server's endpoint URL so its authorisation server can be discovered",
      MCP_OAUTH_MANUAL_REQUIRED_CODE,
    )
  }

  const result = await provisionMcpOauthClient({
    tenantId: request.tenantId,
    serverUrl,
    label: request.label,
    createdBy: await request.resolveCreatedBy(),
  })

  if (result.status === "manual_required") {
    throw new ApiError(422, result.message, MCP_OAUTH_MANUAL_REQUIRED_CODE)
  }
  if (result.status === "pkce_unsupported") {
    throw new ApiError(422, result.message, MCP_OAUTH_PKCE_UNSUPPORTED_CODE)
  }

  return {
    oauthClientId: result.oauthClientId,
    registration: result.registration,
    registrationFailure: result.registrationFailure,
  }
}
