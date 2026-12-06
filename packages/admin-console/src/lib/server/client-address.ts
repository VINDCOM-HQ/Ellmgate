import { isIP } from "node:net"
import { logger } from "#lib/server/server-logger.ts"

export const UNKNOWN_CLIENT_ADDRESS = "unknown"
const UNKNOWN_ADDRESS_LOG_INTERVAL_MS = 60_000
const MAPPED_IPV4_PREFIX = "::ffff:"

const DIRECT_CALLER_PREFIXES = ["/internal/v1/gateway/", "/internal/v1/hivemind/"] as const
const DIRECT_CALLER_PATHS: ReadonlySet<string> = new Set([
  "/api/v1/device/bot-host/audit-events",
  "/api/v1/device/bot-host/delegations",
  "/api/v1/device/bot-host/identity-changes",
  "/api/v1/device/bot-host/lease",
  "/api/v1/device/bot-host/lease/renewals",
  "/api/v1/device/bot-host/revocations",
  "/api/v1/device/bot-host/turn-config",
])

const notices = {
  privatePeerWarned: false,
  unknownLoggedAt: Number.NEGATIVE_INFINITY,
  socketFallbackLoggedAt: Number.NEGATIVE_INFINITY,
}

function addressFrom(read: () => string | undefined): string | null {
  try {
    const address = read()?.trim()
    return address ? address : null
  } catch {
    return null
  }
}

const boundAddresses = new WeakMap<Request, string>()

export function bindRequestClientAddress(request: Request, address: string): void {
  boundAddresses.set(request, address)
}

export function requestClientAddress(request: Request): string {
  return boundAddresses.get(request) ?? UNKNOWN_CLIENT_ADDRESS
}

export function clientAddressOf(
  read: () => string | undefined,
  fallback: () => string | undefined = () => undefined,
  onFallback: () => void = () => {},
): string {
  const address = addressFrom(read)
  if (address) return address
  const socketAddress = addressFrom(fallback)
  if (!socketAddress) return UNKNOWN_CLIENT_ADDRESS
  onFallback()
  return socketAddress
}

export function isDirectCallerPath(pathname: string): boolean {
  return DIRECT_CALLER_PATHS.has(pathname) || DIRECT_CALLER_PREFIXES.some((prefix) => pathname.startsWith(prefix))
}

export function socketFallbackAllowed(addressHeader: string | undefined, headers: Headers, pathname: string): boolean {
  const name = addressHeader?.trim()
  if (!name) return true
  return !headers.has(name) && isDirectCallerPath(pathname)
}

export function noteSocketFallback(nowMs: number = Date.now()): void {
  if (nowMs - notices.socketFallbackLoggedAt < UNKNOWN_ADDRESS_LOG_INTERVAL_MS) return
  notices.socketFallbackLoggedAt = nowMs
  logger.warn(
    "a direct caller sent no ADDRESS_HEADER; the socket address keys its rate limits, check it is not reaching the console past the proxy",
    { event: "client_address", outcome: "socket_fallback" },
  )
}

function privateIpv4(address: string): boolean {
  const [a = -1, b = -1] = address.split(".").map(Number)
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254)
  )
}

function privateIpv6(address: string): boolean {
  const lower = address.toLowerCase()
  if (lower.startsWith(MAPPED_IPV4_PREFIX) && isIP(lower.slice(MAPPED_IPV4_PREFIX.length)) === 4) {
    return privateIpv4(lower.slice(MAPPED_IPV4_PREFIX.length))
  }
  return lower === "::1" || /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower)
}

export function isPrivatePeer(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return privateIpv4(address)
  if (family === 6) return privateIpv6(address)
  return false
}

export function notePeerAddress(address: string, addressHeader: string | undefined): void {
  if (notices.privatePeerWarned || addressHeader?.trim() || !isPrivatePeer(address)) return
  notices.privatePeerWarned = true
  logger.warn(
    "client address is a private network peer and ADDRESS_HEADER is unset; behind a reverse proxy every caller shares one rate-limit bucket",
    { event: "client_address", outcome: "private_peer_without_address_header" },
  )
}

export function noteUnknownClientAddress(nowMs: number = Date.now()): void {
  if (nowMs - notices.unknownLoggedAt < UNKNOWN_ADDRESS_LOG_INTERVAL_MS) return
  notices.unknownLoggedAt = nowMs
  logger.error(
    "client address could not be determined; check ADDRESS_HEADER and XFF_DEPTH against the proxy in front of the console",
    { event: "client_address", outcome: "unknown" },
  )
}

export function resetClientAddressNoticesForTest(): void {
  notices.privatePeerWarned = false
  notices.unknownLoggedAt = Number.NEGATIVE_INFINITY
  notices.socketFallbackLoggedAt = Number.NEGATIVE_INFINITY
}
