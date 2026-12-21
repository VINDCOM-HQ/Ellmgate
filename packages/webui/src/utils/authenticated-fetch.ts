import { gatewayIdentityHeaders } from "./client-type"
import type { EnterpriseConfigContextValue } from "@/context/enterprise-config"
import { bearerFor } from "@vindcom/platform-core/auth/bearer"
import { gatewayAuthHeaders, withoutCallerCredentials, type DeviceProver } from "@/utils/device-proof"
import { getGatewayUrl } from "@/config/gateway-url"

export interface AuthenticatedFetchDeps {
  readonly base: typeof fetch
  readonly bearer: () => string | null | undefined
  readonly gatewayUrl: () => string
  readonly pageHref: () => string
  readonly prove?: DeviceProver
}

function requestTarget(input: RequestInfo | URL, init?: RequestInit): { method: string; url: string } {
  if (input instanceof Request) {
    return { method: (init?.method ?? input.method ?? "GET").toUpperCase(), url: input.url }
  }
  const url = input instanceof URL ? input.href : String(input)
  return { method: (init?.method ?? "GET").toUpperCase(), url }
}

function isGatewayRequest(url: string, deps: AuthenticatedFetchDeps): boolean {
  try {
    return new URL(url, deps.pageHref()).origin === new URL(deps.gatewayUrl()).origin
  } catch {
    return false
  }
}

async function withGatewayHeaders(
  method: string,
  url: string,
  headers: Headers,
  deps: AuthenticatedFetchDeps,
): Promise<Headers> {
  const bearer = deps.bearer()
  const credentials = bearer ? Object.entries(await gatewayAuthHeaders(method, url, bearer, deps.prove)) : []
  const next = new Headers(headers)
  ;[...Object.entries(gatewayIdentityHeaders()), ...credentials].forEach(([name, value]) => next.set(name, value))
  return next
}

export function authenticatedFetchWith(deps: AuthenticatedFetchDeps): typeof fetch {
  const base = deps.base
  return async (input, init) => {
    const stripped = withoutCallerCredentials(init?.headers)
    const { method, url } = requestTarget(input, init)
    const gateway = isGatewayRequest(url, deps)
    const headers = gateway ? await withGatewayHeaders(method, url, stripped, deps) : stripped
    headers.set("Cache-Control", "no-store")
    return base(input, { ...init, headers, ...(gateway ? { redirect: "error" } : {}) })
  }
}

export function createAuthenticatedFetch(enterprise: EnterpriseConfigContextValue | undefined): typeof fetch {
  if (!enterprise) return globalThis.fetch.bind(globalThis)
  return authenticatedFetchWith({
    base: globalThis.fetch.bind(globalThis),
    bearer: () => bearerFor(enterprise.state.tokens),
    gatewayUrl: getGatewayUrl,
    pageHref: () => window.location.href,
  })
}
