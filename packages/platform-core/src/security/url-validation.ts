import { ConsoleUrl } from "../enrollment/console-url"
import { UserAgent } from "../http/user-agent"
import { pinnedHttpsTransport } from "./pinned-https-transport"
import type {
  PinnedConnection as TransportPinnedConnection,
  PinnedTransport as TransportPinnedTransport,
  PinnedTransportTlsOptions as TransportPinnedTlsOptions,
} from "./pinned-https-transport"

type TlsMinVersion = "TLSv1.3" | "TLSv1.2" | "TLSv1.1" | "TLSv1"
interface TlsOptions {
  minVersion?: TlsMinVersion
  rejectUnauthorized?: boolean
}

export namespace UrlValidation {
  export const MINIMUM_TLS_VERSION: TlsOptions["minVersion"] = "TLSv1.2"

  export function tlsOptions(): TlsOptions {
    return {
      minVersion: MINIMUM_TLS_VERSION,
      rejectUnauthorized: true,
    }
  }

  export function isProduction(): boolean {
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
    if (!env) return false
    return env.NODE_ENV === "production" || !!env.TLS_CERT || env.ELLMGATE_REQUIRE_HTTPS === "true"
  }

  export function normalizeBaseUrl(url: string): string {
    return url.trim().replace(/\/+$/, "")
  }

  export function joinUrl(base: string, path: string): string {
    return `${normalizeBaseUrl(base)}/${path.replace(/^\/+/, "")}`
  }

  export const OUTBOUND_URL_ERROR_MESSAGES = {
    invalid_url: "Invalid URL",
    https_required: "Outbound enterprise URL must use HTTPS",
    internal_host: "Outbound enterprise URL must not point to internal metadata/localhost hosts",
    private_ipv4: "Outbound enterprise URL must not point to a private/reserved IPv4 range",
    private_ipv6: "Outbound enterprise URL must not point to a private/reserved IPv6 range",
    too_many_redirects: "Outbound enterprise URL exceeded maximum redirect hops",
    redirect_failed: "Outbound enterprise URL redirect handling failed",
  } as const

  export type OutboundUrlErrorReason = keyof typeof OUTBOUND_URL_ERROR_MESSAGES

  export const OUTBOUND_URL_ERROR_NAME = "OutboundUrlError"

  export function isOutboundUrlErrorReason(value: unknown): value is OutboundUrlErrorReason {
    return typeof value === "string" && Object.hasOwn(OUTBOUND_URL_ERROR_MESSAGES, value)
  }

  export class OutboundUrlError extends Error {
    readonly reason: OutboundUrlErrorReason
    constructor(reason: OutboundUrlErrorReason) {
      super(OUTBOUND_URL_ERROR_MESSAGES[reason])
      this.name = OUTBOUND_URL_ERROR_NAME
      this.reason = reason
    }
  }

  export function assertNotInternal(url: string): void {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new OutboundUrlError("invalid_url")
    }

    if (parsed.protocol !== "https:") {
      throw new OutboundUrlError("https_required")
    }

    const rawHost = parsed.hostname
    const host = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost
    const lowerHost = host.toLowerCase()

    if (allowlistedHosts().has(lowerHost)) {
      return
    }

    if (lowerHost === "metadata.google.internal" || lowerHost === "metadata.goog" || lowerHost === "localhost") {
      throw new OutboundUrlError("internal_host")
    }

    const ipv4 = extractIpv4(lowerHost)
    if (ipv4) {
      if (isPrivateIpv4(ipv4)) {
        throw new OutboundUrlError("private_ipv4")
      }
      return
    }

    if (isIpv6Literal(lowerHost) && isPrivateIpv6(lowerHost)) {
      throw new OutboundUrlError("private_ipv6")
    }
  }

  export async function unpinnedFetchCheckingLiteralHostsOnly(
    url: string,
    init?: Omit<RequestInit, "redirect">,
  ): Promise<Response> {
    const MAX_HOPS = 3
    let currentUrl = url

    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      assertNotInternal(currentUrl)

      const response = await globalThis.fetch(currentUrl, {
        ...init,
        redirect: "manual",
      })

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location")
        if (!location) {
          return response
        }
        if (hop === MAX_HOPS) {
          throw new OutboundUrlError("too_many_redirects")
        }
        currentUrl = new URL(location, currentUrl).toString()
        continue
      }

      return response
    }

    throw new OutboundUrlError("redirect_failed")
  }

  export type BlockedOutboundTargetCode =
    | "invalid_url"
    | "https_required"
    | "blocked_address"
    | "too_many_redirects"
    | "dns_unavailable"

  const BLOCKED_TARGET_MESSAGES: Readonly<Record<BlockedOutboundTargetCode, string>> = {
    invalid_url: "Outbound request URL is invalid",
    https_required: "Outbound request must use HTTPS",
    blocked_address: "Outbound request target is not a permitted public address",
    too_many_redirects: "Outbound request exceeded the maximum redirect hops",
    dns_unavailable: "Pinned outbound requests require a runtime with DNS resolution",
  }

  export class BlockedOutboundTargetError extends Error {
    readonly code: BlockedOutboundTargetCode

    constructor(code: BlockedOutboundTargetCode) {
      super(BLOCKED_TARGET_MESSAGES[code])
      this.name = "BlockedOutboundTargetError"
      this.code = code
    }
  }

  export type AddressResolver = (hostname: string) => Promise<readonly string[]>

  export type PinnedConnection = TransportPinnedConnection
  export type PinnedTransport = TransportPinnedTransport
  export type PinnedTransportTlsOptions = TransportPinnedTlsOptions

  export interface PinnedFetchOptions {
    readonly resolve?: AddressResolver
    readonly maxRedirects?: number
    readonly transport?: PinnedTransport
    readonly userAgent?: string
  }

  export const DEFAULT_OUTBOUND_USER_AGENT = UserAgent.current("Platform")

  export function withUserAgent(init: Omit<RequestInit, "redirect"> | undefined, userAgent: string): RequestInit {
    const headers = new Headers(init?.headers)
    if (!headers.has("user-agent")) headers.set("user-agent", userAgent)
    return { ...init, headers }
  }

  interface PinnedTarget {
    readonly requestUrl: string
    readonly connection?: PinnedConnection
  }

  interface DnsPromisesModule {
    lookup(
      hostname: string,
      options: { all: true; verbatim: true },
    ): Promise<Array<{ address: string; family: number }>>
  }

  const BLOCKED_TARGET_HOSTNAMES: ReadonlySet<string> = new Set([
    "localhost",
    "metadata.google.internal",
    "metadata.goog",
  ])
  const DEFAULT_MAX_PINNED_REDIRECTS = 3

  export function assertResolvedAddressAllowed(address: string): void {
    const normalized = address.trim().toLowerCase()
    const unwrapped = normalized.startsWith("[") && normalized.endsWith("]") ? normalized.slice(1, -1) : normalized
    const scopeless = unwrapped.split("%")[0] ?? unwrapped

    const ipv4 = extractIpv4(scopeless)
    if (ipv4) {
      if (isPrivateIpv4(ipv4) || isMulticastIpv4(ipv4)) {
        throw new BlockedOutboundTargetError("blocked_address")
      }
      return
    }

    if (!isIpv6Literal(scopeless)) {
      throw new BlockedOutboundTargetError("blocked_address")
    }

    if (isPrivateIpv6(scopeless) || isMulticastIpv6(scopeless)) {
      throw new BlockedOutboundTargetError("blocked_address")
    }
  }

  export async function safeFetchPinned(
    url: string,
    init?: Omit<RequestInit, "redirect">,
    options?: PinnedFetchOptions,
  ): Promise<Response> {
    const maxRedirects = options?.maxRedirects ?? DEFAULT_MAX_PINNED_REDIRECTS
    const resolve = options?.resolve ?? resolveHostAddresses
    const transport = options?.transport ?? pinnedHttpsTransport
    const requestInit = withUserAgent(init, options?.userAgent ?? DEFAULT_OUTBOUND_USER_AGENT)
    let currentUrl = url

    for (let hop = 0; hop <= maxRedirects; hop++) {
      const target = await pinOutboundTarget(currentUrl, resolve)
      const response = await transport({
        url: target.requestUrl,
        init: requestInit,
        ...(target.connection === undefined ? {} : { connection: target.connection }),
        tls: tlsOptions(),
      })

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location")
        if (!location) {
          return response
        }
        if (hop === maxRedirects) {
          throw new BlockedOutboundTargetError("too_many_redirects")
        }
        currentUrl = new URL(location, currentUrl).toString()
        continue
      }

      return response
    }

    throw new BlockedOutboundTargetError("too_many_redirects")
  }

  async function pinOutboundTarget(rawUrl: string, resolve: AddressResolver): Promise<PinnedTarget> {
    let parsed: URL
    try {
      parsed = new URL(rawUrl)
    } catch {
      throw new BlockedOutboundTargetError("invalid_url")
    }

    if (parsed.protocol !== "https:") {
      throw new BlockedOutboundTargetError("https_required")
    }

    const rawHost = parsed.hostname
    const hostname = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost
    const lowerHost = hostname.toLowerCase()

    if (lowerHost.length === 0) {
      throw new BlockedOutboundTargetError("blocked_address")
    }
    const operatorAllowed = allowlistedHosts().has(lowerHost)
    if (!operatorAllowed && BLOCKED_TARGET_HOSTNAMES.has(lowerHost)) {
      throw new BlockedOutboundTargetError("blocked_address")
    }

    if (isIpLiteral(lowerHost)) {
      if (!operatorAllowed) assertResolvedAddressAllowed(lowerHost)
      return { requestUrl: parsed.toString() }
    }

    const addresses = await resolve(lowerHost)
    const [pinnedAddress] = addresses
    if (!pinnedAddress) {
      throw new BlockedOutboundTargetError("blocked_address")
    }
    if (!operatorAllowed) {
      for (const address of addresses) {
        assertResolvedAddressAllowed(address)
      }
    }

    return {
      requestUrl: parsed.toString(),
      connection: {
        hostname: lowerHost,
        address: pinnedAddress,
        family: pinnedAddress.includes(":") ? 6 : 4,
      },
    }
  }

  async function resolveHostAddresses(hostname: string): Promise<readonly string[]> {
    const runtime = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process
    const builtin = runtime?.getBuiltinModule?.("dns/promises")
    if (!isDnsPromisesModule(builtin)) {
      throw new BlockedOutboundTargetError("dns_unavailable")
    }
    const records = await builtin.lookup(hostname, { all: true, verbatim: true })
    return records.map((record) => record.address)
  }

  function isDnsPromisesModule(value: unknown): value is DnsPromisesModule {
    return typeof value === "object" && value !== null && "lookup" in value && typeof value.lookup === "function"
  }

  function isIpLiteral(host: string): boolean {
    return extractIpv4(host) !== undefined || isIpv6Literal(host)
  }

  function isMulticastIpv4(ip: string): boolean {
    const first = Number(ip.split(".")[0])
    return first >= 224 && first <= 239
  }

  function isMulticastIpv6(host: string): boolean {
    const firstGroup = host.split(":").find((group) => group.length > 0)
    if (!firstGroup) return false
    const high16 = parseInt(firstGroup.padEnd(4, "0").slice(0, 4), 16)
    return ((high16 >> 8) & 0xff) === 0xff
  }

  function allowlistedHosts(): Set<string> {
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
    const raw = env?.ENTERPRISE_SSRF_ALLOWLIST_HOSTS
    if (!raw) return new Set()
    return new Set(
      raw
        .split(",")
        .map((h) => h.trim().toLowerCase())
        .filter((h) => h.length > 0),
    )
  }

  function extractIpv4(host: string): string | undefined {
    if (isDottedQuad(host)) return host

    const mappedPrefix = host.startsWith("::ffff:") ? host.slice("::ffff:".length) : undefined
    if (mappedPrefix === undefined) return undefined

    if (isDottedQuad(mappedPrefix)) return mappedPrefix

    const hexGroups = mappedPrefix.split(":")
    if (hexGroups.length === 2 && hexGroups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) {
      const high = parseInt(hexGroups[0] as string, 16)
      const low = parseInt(hexGroups[1] as string, 16)
      const octets = [(high >> 8) & 0xff, high & 0xff, (low >> 8) & 0xff, low & 0xff]
      return octets.join(".")
    }

    return undefined
  }

  function isDottedQuad(host: string): boolean {
    const parts = host.split(".")
    if (parts.length !== 4) return false
    return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)
  }

  function isPrivateIpv4(ip: string): boolean {
    const octets = ip.split(".").map(Number) as [number, number, number, number]
    const [a, b] = octets
    const u32 = ((octets[0] << 24) >>> 0) + (octets[1] << 16) + (octets[2] << 8) + octets[3]

    const inRange = (base: string, prefix: number): boolean => {
      const baseOctets = base.split(".").map(Number)
      const baseU32 =
        ((baseOctets[0] as number) << 24) +
        ((baseOctets[1] as number) << 16) +
        ((baseOctets[2] as number) << 8) +
        (baseOctets[3] as number)
      const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0
      return (u32 & mask) >>> 0 === ((baseU32 >>> 0) & mask) >>> 0
    }

    return (
      a === 0 ||
      a === 10 ||
      inRange("100.64.0.0", 10) ||
      a === 127 ||
      (a === 169 && b === 254) ||
      inRange("172.16.0.0", 12) ||
      (a === 192 && b === 168) ||
      inRange("192.0.2.0", 24) ||
      inRange("198.18.0.0", 15) ||
      a >= 240
    )
  }

  function isIpv6Literal(host: string): boolean {
    return host.includes(":") && /^[0-9a-f:]+$/.test(host)
  }

  function isPrivateIpv6(host: string): boolean {
    if (host === "::1" || host === "::") return true

    const firstGroup = host.split(":").find((g) => g.length > 0)
    if (!firstGroup) return false
    const high16 = parseInt(firstGroup.padEnd(4, "0").slice(0, 4), 16)
    const firstByte = (high16 >> 8) & 0xff

    if (firstByte === 0xfc || firstByte === 0xfd) return true
    if (firstByte === 0xfe && (high16 & 0x00c0) >> 6 === 0b10) return true

    return false
  }

  export type AdminConsoleUrlCheck =
    | { valid: true; url: string; identity: ConsoleUrl.Identity }
    | { valid: false; error: string }

  export function validateAdminConsoleUrl(url: string): AdminConsoleUrlCheck {
    const result = ConsoleUrl.canonicalise(url)
    if (!result.ok) return { valid: false, error: `Invalid admin console URL (${result.error}).` }
    if (isProduction() && !result.url.startsWith("https://")) {
      return {
        valid: false,
        error: "HTTPS required in production. Set NODE_ENV=development or ELLMGATE_REQUIRE_HTTPS=false to allow HTTP.",
      }
    }
    return { valid: true, url: result.url, identity: ConsoleUrl.identify(url) }
  }
}
