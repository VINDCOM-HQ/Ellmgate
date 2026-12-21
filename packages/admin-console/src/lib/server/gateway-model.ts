import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import type { LanguageModel } from "ai"
import { houseHeaders } from "./request-correlation"
import { ConsoleGatewayAssertion, type GatewayCredentials } from "./console-gateway-assertion"

export interface GatewayTarget extends GatewayCredentials {
  url: string
  sessionId?: string
}

export const GATEWAY_SESSION_HEADER = "x-ellmgate-session-id"

const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const GATEWAY_API_SEGMENT = "/v1"

export function gatewayRequestHeaders(gateway: GatewayTarget): Record<string, string> {
  const headers: Record<string, string> = { ...houseHeaders(), Authorization: `Bearer ${gateway.serviceToken}` }
  if (gateway.sessionId && SESSION_ID_PATTERN.test(gateway.sessionId)) {
    return { ...headers, [GATEWAY_SESSION_HEADER]: gateway.sessionId }
  }
  return headers
}

function gatewayPrefix(baseUrl: URL): string {
  const path = baseUrl.pathname.replace(/\/+$/, "")
  return path.endsWith(GATEWAY_API_SEGMENT) ? path.slice(0, -GATEWAY_API_SEGMENT.length) : path
}

export function gatewayRoutePath(requestUrl: URL, baseUrl: string): string | null {
  const base = new URL(baseUrl)
  if (requestUrl.origin !== base.origin) return null
  const prefix = gatewayPrefix(base)
  if (prefix && !requestUrl.pathname.startsWith(`${prefix}/`)) return null
  return requestUrl.pathname.slice(prefix.length)
}

function requestUrlOf(input: RequestInfo | URL): URL {
  if (input instanceof Request) return new URL(input.url)
  return new URL(input instanceof URL ? input.href : input)
}

function requestMethodOf(input: RequestInfo | URL, init: RequestInit | undefined): string {
  const method = init?.method ?? (input instanceof Request ? input.method : "GET")
  return method.toUpperCase()
}

function requestHeadersOf(input: RequestInfo | URL, init: RequestInit | undefined): Headers {
  const headers = new Headers(input instanceof Request ? input.headers : undefined)
  new Headers(init?.headers).forEach((value, name) => headers.set(name, value))
  return headers
}

export function assertingFetch(gateway: GatewayTarget, transport: typeof fetch = fetch): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = gatewayRoutePath(requestUrlOf(input), gateway.url)
    if (path === null) throw new Error("The console assistant sends its gateway assertion only to its gateway")
    const assertion = await gateway.assert({ method: requestMethodOf(input, init), path })
    const headers = requestHeadersOf(input, init)
    headers.set(ConsoleGatewayAssertion.HEADER, assertion)
    return transport(input, { ...init, headers, redirect: "error" })
  }
}

export function resolveGatewayModel(gateway: GatewayTarget, providerId: string, modelId: string): LanguageModel {
  const provider = createOpenAICompatible({
    name: "ellmgate-gateway",
    baseURL: gateway.url,
    headers: gatewayRequestHeaders(gateway),
    fetch: assertingFetch(gateway),
  })
  return provider(`${providerId}/${modelId}`)
}
