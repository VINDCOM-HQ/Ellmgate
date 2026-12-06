import { UrlValidation } from "@vindcom/platform-core/security/url-validation"
import { logger } from "./server-logger"
import { hasAuthorizationHeader, normalizeMcpHeaders } from "#lib/mcp-headers.ts"
import { advertisesProtectedResourceMetadata, hasAuthenticationChallenge } from "#lib/mcp-www-authenticate.ts"

export const MCP_PROTOCOL_VERSION = "2025-11-25"

export type McpRemoteServerType = "remote" | "sse"

export const mcpConnectionTestStatuses = [
  "connected",
  "auth_required",
  "error_response",
  "invalid_config",
  "dns_failure",
  "tls_failure",
  "connection_refused",
  "timeout",
  "unreachable",
] as const

export type McpConnectionTestStatus = (typeof mcpConnectionTestStatuses)[number]

export type McpConnectionTestResult = {
  success: boolean
  status: McpConnectionTestStatus
  reachable: boolean
  message: string
  httpStatus?: number
  recommendedCredentialMode?: "per_user_oauth"
}

const DEFAULT_TIMEOUT_MS = 8_000

const MCP_INITIALIZE_BODY = JSON.stringify({
  jsonrpc: "2.0",
  method: "initialize",
  params: {
    protocolVersion: MCP_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "ellmgate-admin-console", version: "1.0.0" },
  },
  id: 1,
})

const DNS_FAILURE_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_NONAME", "ENODATA", "ESERVFAIL", "EREFUSED"])

const TIMEOUT_ERROR_NAMES = new Set(["TimeoutError", "AbortError"])

const TIMEOUT_CODES = new Set(["ETIMEDOUT", "ETIMEOUT", "ConnectionTimeout", "UND_ERR_CONNECT_TIMEOUT"])

const CONNECTION_REFUSED_CODES = new Set(["ECONNREFUSED", "ConnectionRefused"])

const TLS_FAILURE_CODE_PREFIXES = ["ERR_TLS_", "ERR_SSL_", "CERT_", "SELF_SIGNED_", "UNABLE_TO_"]

const TLS_FAILURE_CODES = new Set(["EPROTO", "HOSTNAME_MISMATCH", "DEPTH_ZERO_SELF_SIGNED_CERT"])

const MAX_CAUSE_DEPTH = 5

const GENERIC_ERROR_NAMES: ReadonlySet<string> = new Set(["Error", "TypeError"])

const TRANSPORT_FAILURE_MESSAGES: Record<
  "dns_failure" | "tls_failure" | "connection_refused" | "timeout" | "unreachable",
  string
> = {
  dns_failure: "The endpoint's host name could not be resolved. Check the URL's spelling and this deployment's DNS.",
  tls_failure:
    "The TLS handshake with the endpoint failed. Check the certificate, the host name it covers and the chain the server presents.",
  connection_refused:
    "The endpoint's host refused the connection. Check the port and any firewall between this deployment and the server.",
  timeout: "The endpoint did not answer within the timeout. Check the URL, the port and the network path in between.",
  unreachable: "Could not reach the MCP endpoint. Check the URL, network access, and TLS configuration.",
}

const AUTH_CHALLENGE_MESSAGES = {
  challenged: "The endpoint is reachable and requires authorisation.",
  unchallenged: "The endpoint is reachable but refused the request with no authentication challenge.",
} as const

const AUTH_DETAIL_MESSAGES = {
  oauth:
    " It advertises an OAuth protected-resource document, so set this server's authentication method to per-user OAuth rather than a shared key.",
  credentialRejected: " The credential sent with this probe was rejected.",
  noCredentialSent: " No credential was sent with this probe.",
} as const

const CONNECTED_MESSAGE = "Connection successful. The MCP server accepted the initialize request."

const OPTIONAL_OAUTH_DETAIL =
  " It also advertises an OAuth protected-resource document alongside that success, so per-user OAuth is optional here and may raise the limits this server applies."

function buildRequestHeaders(headers: Record<string, string>): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "User-Agent": "@modelcontextprotocol/sdk",
    "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
    ...normalizeMcpHeaders(headers),
  }
}

function invalidConfig(message: string): McpConnectionTestResult {
  return { success: false, status: "invalid_config", reachable: false, message }
}

function errorChain(error: unknown): readonly unknown[] {
  const chain: unknown[] = []
  const seen = new Set<unknown>()
  let current: unknown = error

  while (current !== null && current !== undefined && chain.length < MAX_CAUSE_DEPTH) {
    if (typeof current === "object") {
      if (seen.has(current)) break
      seen.add(current)
    }
    chain.push(current)
    current = (current as { cause?: unknown }).cause
  }

  return chain
}

function chainStrings(error: unknown, property: "name" | "code"): readonly string[] {
  return errorChain(error)
    .map((entry) => (entry as Record<string, unknown> | null)?.[property])
    .filter((value): value is string => typeof value === "string")
}

function errorName(error: unknown): string {
  const names = chainStrings(error, "name")
  return names.find((name) => !GENERIC_ERROR_NAMES.has(name)) ?? names[0] ?? ""
}

function errorCode(error: unknown): string {
  return chainStrings(error, "code")[0] ?? ""
}

function isTlsFailureCode(code: string): boolean {
  if (TLS_FAILURE_CODES.has(code)) return true
  return TLS_FAILURE_CODE_PREFIXES.some((prefix) => code.startsWith(prefix))
}

export function classifyTransportFailure(error: unknown): McpConnectionTestStatus {
  const name = errorName(error)
  const code = errorCode(error)
  if (name === "DNSException" || DNS_FAILURE_CODES.has(code)) return "dns_failure"
  if (TIMEOUT_ERROR_NAMES.has(name) || TIMEOUT_CODES.has(code)) return "timeout"
  if (CONNECTION_REFUSED_CODES.has(code)) return "connection_refused"
  if (isTlsFailureCode(code)) return "tls_failure"
  return "unreachable"
}

function transportFailure(error: unknown, origin: string): McpConnectionTestResult {
  const status = classifyTransportFailure(error)
  logger.warn("MCP connection test transport failure", {
    origin,
    status,
    errorName: errorName(error),
    errorCode: errorCode(error),
  })
  return {
    success: false,
    status,
    reachable: false,
    message: TRANSPORT_FAILURE_MESSAGES[status as keyof typeof TRANSPORT_FAILURE_MESSAGES],
  }
}

function authorizationRequired(
  httpStatus: number,
  wwwAuthenticate: string | null,
  credentialSupplied: boolean,
): McpConnectionTestResult {
  const challenged = hasAuthenticationChallenge(wwwAuthenticate)
  const advertisesOauth = advertisesProtectedResourceMetadata(wwwAuthenticate)
  const detail = advertisesOauth
    ? AUTH_DETAIL_MESSAGES.oauth
    : credentialSupplied
      ? AUTH_DETAIL_MESSAGES.credentialRejected
      : AUTH_DETAIL_MESSAGES.noCredentialSent

  return {
    success: false,
    status: "auth_required",
    reachable: true,
    message: `${challenged ? AUTH_CHALLENGE_MESSAGES.challenged : AUTH_CHALLENGE_MESSAGES.unchallenged}${detail}`,
    httpStatus,
    ...(advertisesOauth ? { recommendedCredentialMode: "per_user_oauth" as const } : {}),
  }
}

function errorResponseMessage(status: number): string {
  if (status >= 500) {
    return "The endpoint is reachable but responded with a server error. Verify the URL and service health."
  }
  return "The endpoint is reachable but did not accept the MCP initialize request."
}

export async function testRemoteMcpConnection(input: {
  type: McpRemoteServerType
  url: string
  headers: Record<string, string>
  credentialSupplied?: boolean
  timeoutMs?: number
}): Promise<McpConnectionTestResult> {
  const url = input.url.trim()
  if (!url) {
    return invalidConfig("URL is required to test remote MCP servers.")
  }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(url)
  } catch {
    return invalidConfig("URL must be a valid HTTPS address.")
  }

  if (parsedUrl.protocol !== "https:") {
    return invalidConfig("Only HTTPS MCP endpoints can be tested.")
  }

  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const normalizedHeaders = normalizeMcpHeaders(input.headers)

  try {
    const response = await UrlValidation.safeFetchPinned(parsedUrl.toString(), {
      method: "POST",
      headers: buildRequestHeaders(normalizedHeaders),
      body: MCP_INITIALIZE_BODY,
      signal: AbortSignal.timeout(timeoutMs),
    })

    if (response.ok) {
      const advertisesOptionalOauth = advertisesProtectedResourceMetadata(response.headers.get("www-authenticate"))
      return {
        success: true,
        status: "connected",
        reachable: true,
        message: `${CONNECTED_MESSAGE}${advertisesOptionalOauth ? OPTIONAL_OAUTH_DETAIL : ""}`,
        httpStatus: response.status,
        ...(advertisesOptionalOauth ? { recommendedCredentialMode: "per_user_oauth" as const } : {}),
      }
    }

    if (response.status === 401 || response.status === 403) {
      return authorizationRequired(
        response.status,
        response.headers.get("www-authenticate"),
        input.credentialSupplied ?? hasAuthorizationHeader(normalizedHeaders),
      )
    }

    return {
      success: false,
      status: "error_response",
      reachable: true,
      message: errorResponseMessage(response.status),
      httpStatus: response.status,
    }
  } catch (error) {
    if (error instanceof UrlValidation.BlockedOutboundTargetError) {
      logger.warn("MCP connection test blocked a non-public target", { origin: parsedUrl.origin })
      return invalidConfig(
        "The MCP endpoint must resolve to a public HTTPS address. Loopback, private, link-local and metadata targets are blocked.",
      )
    }
    return transportFailure(error, parsedUrl.origin)
  }
}

export async function testMcpServerConnection(input: {
  type: McpRemoteServerType
  url?: string
  headers?: Record<string, string>
  credentialSupplied?: boolean
}): Promise<McpConnectionTestResult> {
  return testRemoteMcpConnection({
    type: input.type,
    url: input.url ?? "",
    headers: input.headers ?? {},
    ...(input.credentialSupplied === undefined ? {} : { credentialSupplied: input.credentialSupplied }),
  })
}
