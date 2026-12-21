import type { ClientOptions } from "@tauri-apps/plugin-http"
import { EngineRequestRefused } from "@ellmgate-ai/sdk/engine-http"
import { targetUrlOf } from "../shell/https-transport"
import type { SidecarEndpoint } from "../shell/server-gate"

export const SIDECAR_USER = "ellmgate"
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export function basicCredential(secret: string): string {
  return `Basic ${btoa(`${SIDECAR_USER}:${secret}`)}`
}

function resolveUrl(input: string): URL | null {
  try {
    return new URL(input)
  } catch {
    return null
  }
}

function isLoopbackUrl(url: URL): boolean {
  const host = url.hostname
  return host === "localhost" || host === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(host)
}

function sidecarPassword(destination: URL, endpoint: SidecarEndpoint | null): string | null {
  if (!endpoint?.password) return null
  const local = resolveUrl(endpoint.url)
  return local?.origin === destination.origin && !local.username && !local.password ? endpoint.password : null
}

export function withSidecarAuth(
  transport: typeof globalThis.fetch,
  endpoint: () => SidecarEndpoint | null,
  development = import.meta.env?.DEV === true && import.meta.env?.VITE_ELLMGATE_ENV === "development",
): typeof globalThis.fetch {
  return async (input, init) => {
    const destination = new URL(targetUrlOf(input), globalThis.location?.href)
    const loopback = isLoopbackUrl(destination)
    if (destination.protocol !== "https:" && (destination.protocol !== "http:" || !loopback || !development)) {
      throw new EngineRequestRefused("Desktop Engine HTTP requests require a loopback destination.")
    }
    if (destination.username || destination.password) {
      throw new EngineRequestRefused("Desktop Engine URLs cannot contain credentials.")
    }
    const password = loopback ? sidecarPassword(destination, endpoint()) : null
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    if (password && !headers.has("Authorization")) headers.set("Authorization", basicCredential(password))
    const guarded: RequestInit & ClientOptions = {
      ...init,
      headers,
      signal: init?.signal === undefined && input instanceof Request ? input.signal : init?.signal,
      redirect: "error",
      maxRedirections: 0,
      ...(loopback ? { proxy: { all: { url: destination.origin, noProxy: "*" } } } : {}),
    }
    const response = await transport(input, guarded)
    if (response.redirected || REDIRECT_STATUSES.has(response.status)) {
      void response.body?.cancel().catch(() => undefined)
      throw new EngineRequestRefused("Desktop Engine requests cannot follow redirects.")
    }
    return response
  }
}
