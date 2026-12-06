import type { SubjectSpace } from "#lib/server/subject-space.ts"
import { UrlValidation } from "@vindcom/platform-core/security/url-validation"
import { MCP_PROTOCOL_VERSION, isValidMcpServerSlug } from "#schema"
import type { McpCredentialMode, McpDiscoveryStatus } from "#schema"
import {
  McpAuthRequiredError,
  McpJsonRpcClient,
  McpProtocolError,
  type McpListToolsResult,
  type McpServerIdentity,
} from "./mcp-jsonrpc-client"
import { consoleCanDiscoverMcpCredentialMode } from "./mcp-discovery-cadence"
import {
  MCP_MAX_TOOLS_PER_SERVER,
  mcpCatalogueHash,
  normaliseMcpToolList,
  planMcpToolIngest,
  type McpExistingToolRow,
  type McpToolDiscoverySource,
  type McpToolIngestPlan,
  type McpToolRejection,
} from "./mcp-discovery-ingest"
import { discoverMcpAuthorization, type McpAuthorizationDiscovery } from "./mcp-discovery-metadata"
import { createMcpDiscoveryStore } from "./mcp-discovery-store"

export const mcpDiscoveryErrorCodes = [
  "not_found",
  "not_remote",
  "invalid_slug",
  "awaiting_credential",
  "observer_unresolved",
  "observed_not_applicable",
  "blocked_target",
  "auth_required",
  "unreachable",
  "protocol_error",
] as const

export type McpDiscoveryErrorCode = (typeof mcpDiscoveryErrorCodes)[number]

export type McpDiscoveryCredentialMode = "none" | "tenant_shared" | "per_user_observed" | "gateway_observed"

const MAX_SYNC_ERROR_LENGTH = 512

const AUTHORIZATION_SCHEME_PATTERN = /^(?:Bearer|DPoP|Basic|Token)\s/i

const DISCOVERY_MESSAGES: Record<McpDiscoveryErrorCode, string> = {
  not_found: "MCP server not found",
  not_remote: "Only remote MCP servers with an HTTPS endpoint can be discovered",
  invalid_slug: "This MCP server has no valid slug, so tool wire names cannot be minted",
  awaiting_credential:
    "This server uses per-user credentials. Discovery needs an explicit, admin-supplied observation credential.",
  observer_unresolved:
    "Observed discovery must be attributable to a signed-in administrator. Sign in to the console and retry.",
  observed_not_applicable:
    "The console lists this server's tools itself, so it does not accept an observed catalogue for it.",
  blocked_target: "The MCP endpoint must resolve to a public HTTPS address",
  auth_required: "The MCP endpoint rejected the discovery credential",
  unreachable: "Could not reach the MCP endpoint",
  protocol_error: "The MCP endpoint did not return a valid tools/list response",
}

export interface McpDiscoveryServerRow {
  readonly id: string
  readonly tenantId: string
  readonly slug: string
  readonly name: string
  readonly type: string
  readonly url: string | null
  readonly enabled: boolean
  readonly credentialMode: McpCredentialMode
  readonly headersEnc: string | null
  readonly connectTimeoutMs: number
}

export interface McpDiscoveryRecordWrite {
  readonly tenantId: string
  readonly mcpServerId: string
  readonly discoveryStatus: McpDiscoveryStatus
  readonly discoveryCredentialMode: McpDiscoveryCredentialMode
  readonly observedByUserId: string | null
  readonly protocolVersion: string
  readonly serverName: string | null
  readonly serverVersion: string | null
  readonly serverTitle: string | null
  readonly serverInstructions: string | null
  readonly capabilityFlags: Record<string, unknown>
  readonly catalogueHash: string | null
  readonly catalogueChanged: boolean
  readonly toolCount: number | null
  readonly syncError: string | null
  readonly synced: boolean
  readonly now: Date
}

export interface McpAuthorizationServerWrite {
  readonly tenantId: string
  readonly issuer: string
  readonly authorizationEndpoint: string
  readonly tokenEndpoint: string
  readonly revocationEndpoint: string | null
  readonly registrationEndpoint: string | null
  readonly jwksUri: string | null
  readonly scopesSupported: readonly string[]
  readonly codeChallengeMethodsSupported: readonly string[]
  readonly issuerParameterSupported: boolean
  readonly cimdSupported: boolean
  readonly idJagProfileSupported: boolean
  readonly discoverySource: string
  readonly pinnedOrigin: string
  readonly prmMetadata: Record<string, unknown> | null
  readonly asMetadata: Record<string, unknown> | null
  readonly metadataHash: string
  readonly fetchedAt: Date
}

export interface McpDiscoveryStore {
  loadServer(tenantId: string, serverId: string): Promise<McpDiscoveryServerRow | null>
  loadHeaders(server: McpDiscoveryServerRow): Promise<Record<string, string>>
  loadExistingTools(tenantId: string, serverId: string): Promise<McpExistingToolRow[]>
  resolveObserverUserId(observer: McpObserver): Promise<string | null>
  findTenantUserId(tenantId: string, userId: string): Promise<string | null>
  applyToolPlan(input: {
    tenantId: string
    serverId: string
    plan: McpToolIngestPlan
    catalogueVersion: number
  }): Promise<void>
  upsertDiscoveryRecord(input: McpDiscoveryRecordWrite): Promise<{ catalogueVersion: number }>
  upsertAuthorizationServer(input: McpAuthorizationServerWrite): Promise<void>
}

export interface McpDiscoveryDependencies {
  readonly store: McpDiscoveryStore
  readonly now: () => Date
  readonly listTools: (input: {
    url: string
    headers: Record<string, string>
    timeoutMs: number
  }) => Promise<McpListToolsResult>
  readonly discoverAuthorization: (input: {
    mcpUrl: string
    resourceMetadataUrl: string | null
  }) => Promise<McpAuthorizationDiscovery>
}

export interface McpDiscoveryActor {
  readonly userId: string
  readonly subjectSpace?: SubjectSpace
  readonly email: string
  readonly isInteractive: boolean
}

export type McpObserver = {
  readonly tenantId: string
  readonly userId: string
  readonly subjectSpace?: SubjectSpace
  readonly email: string
}

export interface McpDiscoveryOutcome {
  readonly status: McpDiscoveryStatus
  readonly catalogueVersion: number
  readonly catalogueHash: string | null
  readonly added: readonly string[]
  readonly removed: readonly string[]
  readonly notObserved: readonly string[]
  readonly definitionDrift: readonly string[]
  readonly descriptionDrift: readonly string[]
  readonly rejected: readonly McpToolRejection[]
  readonly flaggedDescriptions: readonly string[]
  readonly unchanged: number
  readonly truncated: boolean
  readonly observedByUserId: string | null
  readonly discoveryCredentialMode: McpDiscoveryCredentialMode
  readonly authorizationServer: { issuer: string; discoverySource: string } | null
  readonly error: { code: McpDiscoveryErrorCode; message: string } | null
}

export interface McpObservedCatalogueEvidence {
  readonly observedByUserId: string
  readonly protocolVersion: string | null
  readonly serverInfo: McpServerIdentity | null
  readonly instructions: string | null
  readonly capabilities: Record<string, unknown>
  readonly tools: readonly unknown[]
}

export interface McpDiscoveryRequest {
  readonly tenantId: string
  readonly serverId: string
  readonly actor: McpDiscoveryActor
  readonly observerAccessToken?: string
  readonly observedCatalogue?: McpObservedCatalogueEvidence
  readonly dependencies?: Partial<McpDiscoveryDependencies>
}

function defaultDependencies(): McpDiscoveryDependencies {
  return {
    store: createMcpDiscoveryStore(),
    now: () => new Date(),
    listTools: async ({ url, headers, timeoutMs }) => {
      const client = new McpJsonRpcClient({
        url,
        headers,
        timeoutMs,
        fetchImpl: (target, init) =>
          UrlValidation.safeFetchPinned(String(target), init as Omit<RequestInit, "redirect">),
      })
      return client.listTools({ maxTools: MCP_MAX_TOOLS_PER_SERVER })
    },
    discoverAuthorization: async ({ mcpUrl, resourceMetadataUrl }) =>
      discoverMcpAuthorization({ mcpUrl, resourceMetadataUrl }),
  }
}

function emptyOutcome(overrides: Partial<McpDiscoveryOutcome>): McpDiscoveryOutcome {
  return {
    status: "error",
    catalogueVersion: 0,
    catalogueHash: null,
    added: [],
    removed: [],
    notObserved: [],
    definitionDrift: [],
    descriptionDrift: [],
    rejected: [],
    flaggedDescriptions: [],
    unchanged: 0,
    truncated: false,
    observedByUserId: null,
    discoveryCredentialMode: "none",
    authorizationServer: null,
    error: null,
    ...overrides,
  }
}

function failure(code: McpDiscoveryErrorCode, status: McpDiscoveryStatus): McpDiscoveryOutcome {
  return emptyOutcome({ status, error: { code, message: DISCOVERY_MESSAGES[code] } })
}

function truncateSyncError(message: string): string {
  return message.length > MAX_SYNC_ERROR_LENGTH ? message.slice(0, MAX_SYNC_ERROR_LENGTH) : message
}

function isHttpsEndpoint(url: string | null): url is string {
  if (!url) return false
  try {
    return new URL(url).protocol === "https:"
  } catch {
    return false
  }
}

function authorizationHeader(token: string): Record<string, string> {
  return { Authorization: AUTHORIZATION_SCHEME_PATTERN.test(token) ? token : `Bearer ${token}` }
}

interface ResolvedCredential {
  readonly headers: Record<string, string>
  readonly authoritative: boolean
  readonly credentialMode: McpDiscoveryCredentialMode
  readonly observedByUserId: string | null
  readonly discoverySource: McpToolDiscoverySource
}

async function resolveDiscoveryCredential(
  server: McpDiscoveryServerRow,
  request: McpDiscoveryRequest,
  store: McpDiscoveryStore,
): Promise<ResolvedCredential | McpDiscoveryErrorCode> {
  if (server.credentialMode === "none" || server.credentialMode === "tenant_shared") {
    return {
      headers: await store.loadHeaders(server),
      authoritative: true,
      credentialMode: server.credentialMode === "none" ? "none" : "tenant_shared",
      observedByUserId: null,
      discoverySource: "admin_probe",
    }
  }

  if (server.credentialMode !== "per_user_oauth") return "awaiting_credential"
  if (!request.observerAccessToken) return "awaiting_credential"
  if (!request.actor.isInteractive) return "observer_unresolved"

  const observedByUserId = await store.resolveObserverUserId({
    tenantId: request.tenantId,
    userId: request.actor.userId,
    subjectSpace: request.actor.subjectSpace,
    email: request.actor.email,
  })
  if (!observedByUserId) return "observer_unresolved"

  return {
    headers: authorizationHeader(request.observerAccessToken),
    authoritative: false,
    credentialMode: "per_user_observed",
    observedByUserId,
    discoverySource: "admin_observed",
  }
}

async function resolveSubmittedCatalogueCredential(
  server: McpDiscoveryServerRow,
  tenantId: string,
  evidence: McpObservedCatalogueEvidence,
  store: McpDiscoveryStore,
): Promise<ResolvedCredential | McpDiscoveryErrorCode> {
  if (consoleCanDiscoverMcpCredentialMode(server.credentialMode)) return "observed_not_applicable"

  const observedByUserId = await store.findTenantUserId(tenantId, evidence.observedByUserId)
  if (!observedByUserId) return "observer_unresolved"

  return {
    headers: {},
    authoritative: false,
    credentialMode: "gateway_observed",
    observedByUserId,
    discoverySource: "gateway_observed",
  }
}

function submittedCatalogueLister(evidence: McpObservedCatalogueEvidence): McpDiscoveryDependencies["listTools"] {
  return async () => ({
    tools: [...evidence.tools],
    truncated: false,
    serverInfo: evidence.serverInfo,
    instructions: evidence.instructions,
    capabilities: evidence.capabilities,
    protocolVersion: evidence.protocolVersion,
  })
}

async function noAuthorizationChain(): Promise<McpAuthorizationDiscovery> {
  return { prm: null, authorizationServer: null, error: null }
}

function classifyListError(error: unknown): McpDiscoveryErrorCode {
  if (error instanceof UrlValidation.BlockedOutboundTargetError) return "blocked_target"
  if (error instanceof McpAuthRequiredError) return "auth_required"
  if (error instanceof McpProtocolError) return "protocol_error"
  return "unreachable"
}

async function persistAuthorization(
  discovery: McpAuthorizationDiscovery,
  tenantId: string,
  now: Date,
  store: McpDiscoveryStore,
): Promise<{ issuer: string; discoverySource: string } | null> {
  const metadata = discovery.authorizationServer
  if (!metadata) return null
  await store.upsertAuthorizationServer({
    tenantId,
    issuer: metadata.issuer,
    authorizationEndpoint: metadata.authorizationEndpoint,
    tokenEndpoint: metadata.tokenEndpoint,
    revocationEndpoint: metadata.revocationEndpoint,
    registrationEndpoint: metadata.registrationEndpoint,
    jwksUri: metadata.jwksUri,
    scopesSupported: metadata.scopesSupported,
    codeChallengeMethodsSupported: metadata.codeChallengeMethodsSupported,
    issuerParameterSupported: metadata.issuerParameterSupported,
    cimdSupported: metadata.cimdSupported,
    idJagProfileSupported: metadata.idJagProfileSupported,
    discoverySource: metadata.discoverySource,
    pinnedOrigin: metadata.pinnedOrigin,
    prmMetadata: discovery.prm?.raw ?? null,
    asMetadata: metadata.raw,
    metadataHash: metadata.metadataHash,
    fetchedAt: now,
  })
  return {
    issuer: metadata.issuer,
    discoverySource: metadata.discoverySource,
  }
}

export async function runMcpDiscovery(request: McpDiscoveryRequest): Promise<McpDiscoveryOutcome> {
  const submitted = request.observedCatalogue
  const dependencies: McpDiscoveryDependencies = {
    ...defaultDependencies(),
    ...request.dependencies,
    ...(submitted
      ? { listTools: submittedCatalogueLister(submitted), discoverAuthorization: noAuthorizationChain }
      : {}),
  }
  const { store, now: clock } = dependencies
  const now = clock()

  const server = await store.loadServer(request.tenantId, request.serverId)
  if (!server || server.tenantId !== request.tenantId) return failure("not_found", "error")

  const writeRecord = async (input: Omit<McpDiscoveryRecordWrite, "tenantId" | "mcpServerId" | "now">) =>
    store.upsertDiscoveryRecord({ tenantId: request.tenantId, mcpServerId: server.id, now, ...input })

  const baseRecord = {
    protocolVersion: MCP_PROTOCOL_VERSION,
    serverName: null,
    serverVersion: null,
    serverTitle: null,
    serverInstructions: null,
    capabilityFlags: {},
    catalogueHash: null,
    catalogueChanged: false,
    toolCount: null,
    synced: false,
  }

  if (!isHttpsEndpoint(server.url) || server.type !== "remote") {
    await writeRecord({
      ...baseRecord,
      discoveryStatus: "error",
      discoveryCredentialMode: "none",
      observedByUserId: null,
      syncError: truncateSyncError(DISCOVERY_MESSAGES.not_remote),
    })
    return failure("not_remote", "error")
  }

  if (!isValidMcpServerSlug(server.slug)) {
    await writeRecord({
      ...baseRecord,
      discoveryStatus: "error",
      discoveryCredentialMode: "none",
      observedByUserId: null,
      syncError: truncateSyncError(DISCOVERY_MESSAGES.invalid_slug),
    })
    return failure("invalid_slug", "error")
  }

  const credential = submitted
    ? await resolveSubmittedCatalogueCredential(server, request.tenantId, submitted, store)
    : await resolveDiscoveryCredential(server, request, store)
  if (typeof credential === "string") {
    if (submitted) return failure(credential, "error")
    await writeRecord({
      ...baseRecord,
      discoveryStatus: "awaiting_credential",
      discoveryCredentialMode: "none",
      observedByUserId: null,
      syncError: truncateSyncError(DISCOVERY_MESSAGES[credential]),
    })
    return failure(credential, "awaiting_credential")
  }

  let listResult: McpListToolsResult
  try {
    listResult = await dependencies.listTools({
      url: server.url,
      headers: credential.headers,
      timeoutMs: server.connectTimeoutMs,
    })
  } catch (error) {
    const code = classifyListError(error)
    const status: McpDiscoveryStatus = code === "auth_required" ? "awaiting_credential" : "error"
    const resourceMetadataUrl = error instanceof McpAuthRequiredError ? error.resourceMetadataUrl : null
    let authorizationServer: McpDiscoveryOutcome["authorizationServer"] = null
    if (code === "auth_required" || code === "protocol_error") {
      const discovery = await dependencies.discoverAuthorization({ mcpUrl: server.url, resourceMetadataUrl })
      authorizationServer = await persistAuthorization(discovery, request.tenantId, now, store)
    }
    await writeRecord({
      ...baseRecord,
      discoveryStatus: status,
      discoveryCredentialMode: credential.credentialMode,
      observedByUserId: credential.observedByUserId,
      syncError: truncateSyncError(DISCOVERY_MESSAGES[code]),
    })
    return emptyOutcome({
      status,
      discoveryCredentialMode: credential.credentialMode,
      observedByUserId: credential.observedByUserId,
      authorizationServer,
      error: { code, message: DISCOVERY_MESSAGES[code] },
    })
  }

  const { tools, rejected } = await normaliseMcpToolList({ slug: server.slug, tools: listResult.tools })
  const existing = await store.loadExistingTools(request.tenantId, server.id)
  const plan = planMcpToolIngest({
    discovered: tools,
    existing,
    authoritative: credential.authoritative,
    now,
    discoverySource: credential.discoverySource,
  })
  const catalogueHash = await mcpCatalogueHash(tools)
  const catalogueChanged =
    plan.inserts.length > 0 ||
    plan.removals.length > 0 ||
    plan.definitionDrift.length > 0 ||
    plan.descriptionDrift.length > 0

  const discovery = await dependencies.discoverAuthorization({ mcpUrl: server.url, resourceMetadataUrl: null })
  const authorizationServer = await persistAuthorization(discovery, request.tenantId, now, store)

  const { catalogueVersion } = await writeRecord({
    protocolVersion: listResult.protocolVersion ?? MCP_PROTOCOL_VERSION,
    serverName: listResult.serverInfo?.name ?? null,
    serverVersion: listResult.serverInfo?.version ?? null,
    serverTitle: listResult.serverInfo?.title ?? null,
    serverInstructions: listResult.instructions,
    capabilityFlags: listResult.capabilities,
    catalogueHash,
    catalogueChanged,
    toolCount: tools.length,
    discoveryStatus: "synced",
    discoveryCredentialMode: credential.credentialMode,
    observedByUserId: credential.observedByUserId,
    syncError: null,
    synced: true,
  })

  await store.applyToolPlan({ tenantId: request.tenantId, serverId: server.id, plan, catalogueVersion })

  return {
    status: "synced",
    catalogueVersion,
    catalogueHash,
    added: plan.added,
    removed: plan.removed,
    notObserved: plan.notObserved,
    definitionDrift: plan.definitionDrift,
    descriptionDrift: plan.descriptionDrift,
    rejected,
    flaggedDescriptions: tools.filter((tool) => tool.injectionSignals.length > 0).map((tool) => tool.toolName),
    unchanged: plan.unchanged,
    truncated: listResult.truncated,
    observedByUserId: credential.observedByUserId,
    discoveryCredentialMode: credential.credentialMode,
    authorizationServer,
    error: null,
  }
}
