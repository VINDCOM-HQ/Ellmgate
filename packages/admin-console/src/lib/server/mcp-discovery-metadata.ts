import { canonicalJsonDigest } from "@vindcom/platform-core/security/mcp-tool-hash"
import { ConsoleCalleeApi } from "@vindcom/platform-core/internal-api/console-callee"
import { ConsoleGatewayContract } from "@vindcom/platform-core/internal-api/console-gateway"
import { InternalRoute } from "@vindcom/platform-core/internal-api/route"
import { ERROR_CODE_HEADER } from "@vindcom/platform-core/http/error-body"
import { gatewayServiceTarget } from "#lib/server/gateway-auth.ts"
import { houseHeaders } from "#lib/server/request-correlation.ts"
import { readCappedResponseText } from "#lib/server/capped-response-text.ts"

const DISCOVERY_TIMEOUT_MS = 30_000
const MAX_DISCOVERY_RESPONSE_BYTES = 1_048_576

export const mcpAuthorizationDiscoveryErrors = [
  "gateway_not_configured",
  "gateway_unavailable",
  "invalid_response",
  "blocked_target",
  "no_protected_resource_metadata",
  "protected_resource_mismatch",
  "no_authorization_server_metadata",
] as const

export type McpAuthorizationDiscoveryError = (typeof mcpAuthorizationDiscoveryErrors)[number]

const REFUSAL_CODES: Readonly<Record<string, McpAuthorizationDiscoveryError>> = {
  mcp_discovery_target_refused: "blocked_target",
  mcp_protected_resource_metadata_unavailable: "no_protected_resource_metadata",
  mcp_protected_resource_mismatch: "protected_resource_mismatch",
  mcp_authorization_server_metadata_unavailable: "no_authorization_server_metadata",
}

export type McpAuthorizationServerDiscoverySource =
  ConsoleCalleeApi.McpAuthorizationDiscovery["authorizationServer"]["metadataSource"]

export interface McpProtectedResourceMetadata {
  readonly resource: string
  readonly authorizationServers: readonly string[]
  readonly scopesSupported: readonly string[]
  readonly sourceUrl: string
  readonly crossOriginPointerRejected: boolean
  readonly raw: Record<string, unknown>
}

export interface McpAuthorizationServerMetadata {
  readonly issuer: string
  readonly authorizationEndpoint: string
  readonly tokenEndpoint: string
  readonly revocationEndpoint: string | null
  readonly registrationEndpoint: string | null
  readonly serviceDocumentation: string | null
  readonly jwksUri: string | null
  readonly scopesSupported: readonly string[]
  readonly codeChallengeMethodsSupported: readonly string[]
  readonly issuerParameterSupported: boolean
  readonly cimdSupported: boolean
  readonly idJagProfileSupported: boolean
  readonly discoverySource: McpAuthorizationServerDiscoverySource
  readonly pinnedOrigin: string
  readonly metadataHash: string
  readonly raw: Record<string, unknown>
}

export interface McpAuthorizationDiscovery {
  readonly prm: McpProtectedResourceMetadata | null
  readonly authorizationServer: McpAuthorizationServerMetadata | null
  readonly error: McpAuthorizationDiscoveryError | null
}

export interface McpAuthorizationDiscoveryInput {
  readonly mcpUrl: string
  readonly resourceMetadataUrl?: string | null
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
}

function failed(error: McpAuthorizationDiscoveryError): McpAuthorizationDiscovery {
  return { prm: null, authorizationServer: null, error }
}

function discoveryUrl(baseUrl: string): string {
  return InternalRoute.urlFor(baseUrl, ConsoleGatewayContract.route("console.mcpAuthorizationDiscoveries.create"))
}

function requestBody(input: McpAuthorizationDiscoveryInput): Record<string, string> {
  const resourceMetadataUrl = input.resourceMetadataUrl?.trim() ?? ""
  return {
    mcpServerUrl: input.mcpUrl.trim(),
    ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}),
  }
}

function refusalOf(response: Response): McpAuthorizationDiscoveryError {
  if (response.status !== 422) return "gateway_unavailable"
  return REFUSAL_CODES[response.headers.get(ERROR_CODE_HEADER) ?? ""] ?? "gateway_unavailable"
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

async function toDiscovery(answer: ConsoleCalleeApi.McpAuthorizationDiscovery): Promise<McpAuthorizationDiscovery> {
  const { protectedResource: prm, authorizationServer: server } = answer
  const pinnedOrigin = originOf(server.metadataUrl)
  if (!pinnedOrigin) return failed("invalid_response")
  return {
    prm: {
      resource: prm.resource,
      authorizationServers: prm.authorizationServers,
      scopesSupported: prm.scopesSupported,
      sourceUrl: prm.metadataUrl,
      crossOriginPointerRejected: prm.pointerRejected,
      raw: prm.document,
    },
    authorizationServer: {
      issuer: server.issuer,
      authorizationEndpoint: server.authorizationEndpoint,
      tokenEndpoint: server.tokenEndpoint,
      revocationEndpoint: server.revocationEndpoint,
      registrationEndpoint: server.registrationEndpoint,
      serviceDocumentation: server.serviceDocumentation,
      jwksUri: server.jwksUri,
      scopesSupported: server.scopesSupported,
      codeChallengeMethodsSupported: server.codeChallengeMethodsSupported,
      issuerParameterSupported: server.issuerParameterSupported,
      cimdSupported: server.cimdSupported,
      idJagProfileSupported: server.idJagProfileSupported,
      discoverySource: server.metadataSource,
      pinnedOrigin,
      metadataHash: await canonicalJsonDigest(server.document),
      raw: server.document,
    },
    error: null,
  }
}

async function readAnswer(response: Response): Promise<McpAuthorizationDiscovery> {
  const raw = await readCappedResponseText(response, MAX_DISCOVERY_RESPONSE_BYTES)
  if (raw === null) return failed("invalid_response")
  let document: unknown
  try {
    document = JSON.parse(raw)
  } catch {
    return failed("invalid_response")
  }
  const parsed = ConsoleCalleeApi.McpAuthorizationDiscoveryResponse.safeParse(document)
  if (!parsed.success) return failed("invalid_response")
  return toDiscovery(parsed.data.data)
}

export async function discoverMcpAuthorization(
  input: McpAuthorizationDiscoveryInput,
): Promise<McpAuthorizationDiscovery> {
  const target = gatewayServiceTarget()
  if (target.status === "not_configured") return failed("gateway_not_configured")
  if (target.status === "misconfigured") return failed("gateway_unavailable")

  const send = input.fetchImpl ?? fetch
  let response: Response
  try {
    response = await send(discoveryUrl(target.baseUrl), {
      method: "POST",
      headers: {
        ...houseHeaders(),
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: target.authorization,
      },
      body: JSON.stringify(requestBody(input)),
      signal: AbortSignal.timeout(input.timeoutMs ?? DISCOVERY_TIMEOUT_MS),
    })
  } catch {
    return failed("gateway_unavailable")
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    return failed(refusalOf(response))
  }

  try {
    return await readAnswer(response)
  } catch {
    return failed("invalid_response")
  }
}
