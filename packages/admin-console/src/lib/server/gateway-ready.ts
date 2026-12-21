import { requireHttpTransport } from "@vindcom/platform-core/http/transport-policy"
import { z } from "zod"
import { env } from "#runtime-env"
import { houseHeaders } from "#lib/server/request-correlation.ts"

const READY_TIMEOUT_MS = 750
const READY_CACHE_MS = 5_000
const READY_PATH = "/ready"

const GatewayReadyBody = z.object({ status: z.literal("ok") })

export type GatewayReadyFetch = (url: string, init: RequestInit) => Promise<Response>

export type GatewayReadyProbeOptions = {
  readonly gatewayUrl: () => string | undefined
  readonly fetchImpl: GatewayReadyFetch
  readonly now: () => number
  readonly timeoutMs: number
  readonly cacheMs: number
}

export type GatewayReadyProbe = {
  readonly probe: () => Promise<boolean>
  readonly reset: () => void
}

type CachedReady = { readonly url: string; readonly at: number; readonly ok: boolean }
type InFlightReady = { readonly url: string; readonly promise: Promise<boolean> }

export function gatewayReadyUrl(gatewayUrl: string | undefined): string | null {
  const trimmed = gatewayUrl?.trim()
  if (!trimmed) return null
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return null
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null
  if (url.username || url.password || url.search || url.hash) return null
  return `${url.toString().replace(/\/+$/, "")}${READY_PATH}`
}

export function isGatewayReadyReply(status: number, body: unknown): boolean {
  return status === 200 && GatewayReadyBody.safeParse(body).success
}

async function fetchReady(url: string, fetchImpl: GatewayReadyFetch, timeoutMs: number): Promise<boolean> {
  try {
    requireHttpTransport(url)
    const response = await fetchImpl(url, {
      method: "GET",
      redirect: "error",
      headers: { ...houseHeaders(), Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined)
      return false
    }
    const body: unknown = await response.json().catch(() => null)
    return isGatewayReadyReply(response.status, body)
  } catch {
    return false
  }
}

export function createGatewayReadyProbe(options: GatewayReadyProbeOptions): GatewayReadyProbe {
  let cached: CachedReady | null = null
  let inFlight: InFlightReady | null = null

  const start = (url: string): Promise<boolean> => {
    const promise: Promise<boolean> = fetchReady(url, options.fetchImpl, options.timeoutMs)
      .then((ok) => {
        cached = { url, at: options.now(), ok }
        return ok
      })
      .finally(() => {
        if (inFlight?.promise === promise) inFlight = null
      })
    inFlight = { url, promise }
    return promise
  }

  const probe = async (): Promise<boolean> => {
    const url = gatewayReadyUrl(options.gatewayUrl())
    if (!url) return false
    if (cached && cached.url === url && options.now() - cached.at < options.cacheMs) return cached.ok
    if (inFlight && inFlight.url === url) return inFlight.promise
    return start(url)
  }

  const reset = (): void => {
    cached = null
    inFlight = null
  }

  return { probe, reset }
}

function configuredGatewayUrl(): string | undefined {
  try {
    return env().GATEWAY_URL
  } catch {
    return undefined
  }
}

const gatewayReady = createGatewayReadyProbe({
  gatewayUrl: configuredGatewayUrl,
  fetchImpl: (url, init) => fetch(url, init),
  now: () => Date.now(),
  timeoutMs: READY_TIMEOUT_MS,
  cacheMs: READY_CACHE_MS,
})

export function probeGatewayReady(): Promise<boolean> {
  return gatewayReady.probe()
}

export function resetGatewayReadyCache(): void {
  gatewayReady.reset()
}
