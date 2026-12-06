import { z } from "zod"
import { UrlValidation } from "@vindcom/platform-core/security/url-validation"

const REGISTRATION_TIMEOUT_MS = 10_000
const MAX_REGISTRATION_RESPONSE_BYTES = 65_536
const MAX_CLIENT_ID_LENGTH = 2048
const MAX_CLIENT_SECRET_LENGTH = 4096
const MAX_REGISTRATION_ACCESS_TOKEN_LENGTH = 4096
const MAX_URL_LENGTH = 2048
const MAX_AUTH_METHOD_LENGTH = 64
const PUBLIC_AUTH_METHOD = "none"
const CONFIDENTIAL_AUTH_METHOD = "client_secret_post"
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "::1"])

export const mcpDynamicRegistrationFailures = ["blocked_target", "refused", "unreachable", "unreadable"] as const

export type McpDynamicRegistrationFailure = (typeof mcpDynamicRegistrationFailures)[number]

export interface McpDynamicClientRegistration {
  readonly clientId: string
  readonly clientSecret: string | null
  readonly tokenEndpointAuthMethod: string
  readonly registrationAccessToken: string | null
  readonly registrationClientUri: string | null
}

export type McpDynamicClientRegistrationResult =
  | { readonly status: "registered"; readonly registration: McpDynamicClientRegistration }
  | { readonly status: "failed"; readonly failure: McpDynamicRegistrationFailure }

export type McpDynamicClientDeregistrationResult =
  | { readonly status: "deregistered" }
  | { readonly status: "failed"; readonly failure: McpDynamicRegistrationFailure }

export interface McpDynamicClientRegistrationRequest {
  readonly registrationEndpoint: string
  readonly redirectUri: string
  readonly scopes: readonly string[]
  readonly label: string
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
}

export interface McpDynamicClientDeregistrationRequest {
  readonly registrationClientUri: string
  readonly registrationAccessToken: string
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
}

const RegistrationResponseSchema = z.object({
  client_id: z.string().trim().min(1).max(MAX_CLIENT_ID_LENGTH),
  client_secret: z.string().min(1).max(MAX_CLIENT_SECRET_LENGTH).optional(),
  token_endpoint_auth_method: z.string().trim().min(1).max(MAX_AUTH_METHOD_LENGTH).optional(),
  registration_access_token: z.string().min(1).max(MAX_REGISTRATION_ACCESS_TOKEN_LENGTH).optional(),
  registration_client_uri: z.string().trim().min(1).max(MAX_URL_LENGTH).optional(),
})

export function isPermittedOutboundHttpsUrl(url: string | null | undefined): boolean {
  if (typeof url !== "string" || url.trim().length === 0) return false
  try {
    UrlValidation.assertNotInternal(url.trim())
    return true
  } catch {
    return false
  }
}

export function applicationTypeForRedirectUri(redirectUri: string): "native" | "web" {
  try {
    const hostname = new URL(redirectUri.trim()).hostname.toLowerCase()
    const host = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname
    return LOOPBACK_HOSTS.has(host) ? "native" : "web"
  } catch {
    return "web"
  }
}

function outboundFetch(fetchImpl: typeof fetch | undefined): typeof fetch {
  if (fetchImpl) return fetchImpl
  return ((url: URL | RequestInfo, init?: RequestInit) =>
    UrlValidation.safeFetchPinned(String(url), init)) as unknown as typeof fetch
}

async function readCappedText(response: Response, maxBytes: number): Promise<string | null> {
  const declaredLength = Number(response.headers.get("content-length"))
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) return null

  const stream = response.body
  if (!stream) return ""

  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }

  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(merged)
}

function resolveAuthMethod(clientSecret: string | undefined, advertised: string | undefined): string {
  if (!clientSecret) return PUBLIC_AUTH_METHOD
  return advertised && advertised !== PUBLIC_AUTH_METHOD ? advertised : CONFIDENTIAL_AUTH_METHOD
}

function toRegistration(document: z.infer<typeof RegistrationResponseSchema>): McpDynamicClientRegistration {
  const managementUri = isPermittedOutboundHttpsUrl(document.registration_client_uri)
    ? (document.registration_client_uri ?? null)
    : null
  return {
    clientId: document.client_id,
    clientSecret: document.client_secret ?? null,
    tokenEndpointAuthMethod: resolveAuthMethod(document.client_secret, document.token_endpoint_auth_method),
    registrationAccessToken: managementUri ? (document.registration_access_token ?? null) : null,
    registrationClientUri: managementUri,
  }
}

export async function registerMcpDynamicClient(
  request: McpDynamicClientRegistrationRequest,
): Promise<McpDynamicClientRegistrationResult> {
  const endpoint = request.registrationEndpoint.trim()
  if (!isPermittedOutboundHttpsUrl(endpoint)) return { status: "failed", failure: "blocked_target" }

  const body = {
    client_name: request.label,
    redirect_uris: [request.redirectUri],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: PUBLIC_AUTH_METHOD,
    application_type: applicationTypeForRedirectUri(request.redirectUri),
    scope: request.scopes.join(" "),
  }

  let response: Response
  try {
    response = await outboundFetch(request.fetchImpl)(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(request.timeoutMs ?? REGISTRATION_TIMEOUT_MS),
    })
  } catch (error) {
    if (error instanceof UrlValidation.BlockedOutboundTargetError) {
      return { status: "failed", failure: "blocked_target" }
    }
    return { status: "failed", failure: "unreachable" }
  }

  if (!response.ok) return { status: "failed", failure: "refused" }

  let raw: string | null
  try {
    raw = await readCappedText(response, MAX_REGISTRATION_RESPONSE_BYTES)
  } catch {
    return { status: "failed", failure: "unreadable" }
  }
  if (raw === null) return { status: "failed", failure: "unreadable" }

  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(raw)
  } catch {
    return { status: "failed", failure: "unreadable" }
  }

  const document = RegistrationResponseSchema.safeParse(parsedJson)
  if (!document.success) return { status: "failed", failure: "unreadable" }

  return { status: "registered", registration: toRegistration(document.data) }
}

export async function deregisterMcpDynamicClient(
  request: McpDynamicClientDeregistrationRequest,
): Promise<McpDynamicClientDeregistrationResult> {
  const managementUri = request.registrationClientUri.trim()
  if (!isPermittedOutboundHttpsUrl(managementUri)) return { status: "failed", failure: "blocked_target" }

  let response: Response
  try {
    response = await outboundFetch(request.fetchImpl)(managementUri, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${request.registrationAccessToken}`, Accept: "application/json" },
      signal: AbortSignal.timeout(request.timeoutMs ?? REGISTRATION_TIMEOUT_MS),
    })
  } catch (error) {
    if (error instanceof UrlValidation.BlockedOutboundTargetError) {
      return { status: "failed", failure: "blocked_target" }
    }
    return { status: "failed", failure: "unreachable" }
  }

  if (response.ok || response.status === 404) return { status: "deregistered" }
  return { status: "failed", failure: "refused" }
}
