import { developmentTransport } from "@vindcom/platform-core/http/transport-policy"
import { createHash } from "node:crypto"
import { z } from "zod"
import { ProviderFactory } from "@vindcom/enterprise-core/oidc/provider-factory"
import { COMMUNITY_TOKEN_AUDIENCE } from "@vindcom/platform-core/auth/community-clients"
import { CONSOLE_ASSISTANT_CLIENT_ID, CONSOLE_CHAT_CLIENT_ID } from "./console-client-ids"
import { GatewayDevicePolicy } from "./gateway-device-policy"
import { TrustedIssuersDocument } from "@vindcom/platform-core/internal-api/trusted-issuers"
import { isIdentityProviderActive, type GatewayIdentityProvider } from "./identity-provider-types"
import { exchangesAtConsole } from "./token-exchange-providers"
import { consoleExchangeClientIds } from "./token-exchange-clients"

const TENANT_CLAIM = "tid"
const DEFAULT_ABSOLUTE_TIMEOUT_HOURS = 24
const WELL_KNOWN_PATH = "/.well-known/openid-configuration"
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"])
const MUTABLE_IDENTITY_CLAIMS = new Set([
  "email",
  "emails",
  "email_verified",
  "preferred_username",
  "upn",
  "unique_name",
  "name",
  "given_name",
  "family_name",
  "middle_name",
  "nickname",
  "phone_number",
  "phone_number_verified",
  "picture",
  "profile",
  "website",
  "address",
  "locale",
  "zoneinfo",
])

export function isMutableIdentityClaim(claim: string): boolean {
  return MUTABLE_IDENTITY_CLAIMS.has(claim.trim().toLowerCase())
}

export const ClaimName = TrustedIssuersDocument.ClaimName

const PublicSigningKeyCandidate = z.object(TrustedIssuersDocument.PublicSigningKeyShape)
const TrustedIssuerList = TrustedIssuersDocument.IssuerList

export const TrustedIssuersResponse = TrustedIssuersDocument.Document

export type TrustedIssuersResponse = z.infer<typeof TrustedIssuersResponse>
type LocalIssuerEntry = TrustedIssuersDocument.LocalIssuer
type EnterpriseIssuerEntry = TrustedIssuersDocument.EnterpriseIssuer
type PublicSigningKey = TrustedIssuersDocument.PublicSigningKey
type SessionPolicy = TrustedIssuersDocument.SessionPolicy

export type TrustedIssuerWarning = (message: string, fields: Record<string, string>) => void

export interface TrustedIssuersInput {
  localIssuer: string
  localJwks: { keys: readonly unknown[] }
  consoleAssertionKeys?: readonly unknown[]
  identityProvider: GatewayIdentityProvider | null
  absoluteTimeoutHours: number | null
  idpSuppliesAuthTime: boolean
  devicePolicy?: GatewayDevicePolicy | null
  logging?: TrustedIssuersDocument.Logging
  warn: TrustedIssuerWarning
}

const ordinal = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

function publicSigningKeys(keys: readonly unknown[], warn: TrustedIssuerWarning): PublicSigningKey[] {
  const parsed = keys.flatMap((key) => {
    const candidate = PublicSigningKeyCandidate.safeParse(key)
    if (candidate.success) return [candidate.data]
    warn("console signing key skipped: not a complete RS256 public key", {})
    return []
  })
  const unique = parsed.filter((key, index) => parsed.findIndex((other) => other.kid === key.kid) === index)
  return unique.sort((a, b) => ordinal(a.kid, b.kid))
}

function assertionKeys(
  keys: readonly unknown[],
  local: readonly PublicSigningKey[],
  warn: TrustedIssuerWarning,
): TrustedIssuersDocument.ConsoleAssertionKey[] {
  const localKids = new Set(local.map((key) => key.kid))
  const parsed = keys.flatMap((key) => {
    const candidate = TrustedIssuersDocument.ConsoleAssertionKey.safeParse(key)
    if (!candidate.success) {
      warn("console assertion key skipped: not a complete RS256 public key with an assertion kid", {})
      return []
    }
    if (localKids.has(candidate.data.kid)) {
      warn("console assertion key skipped: its kid is also a local issuer key", {})
      return []
    }
    return [candidate.data]
  })
  const unique = parsed.filter((key, index) => parsed.findIndex((other) => other.kid === key.kid) === index)
  return unique.sort((a, b) => ordinal(a.kid, b.kid))
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort(ordinal)
}

export function safeDiscoveryUrl(raw: string): string | null {
  const url = URL.parse(raw)
  if (!url) return null
  const transport =
    url.protocol === "https:" ||
    (url.protocol === "http:" && developmentTransport() && LOOPBACK_HOSTS.has(url.hostname))
  const clean = !url.username && !url.password && !url.search && !url.hash
  return transport && clean && url.pathname.endsWith(WELL_KNOWN_PATH) ? url.href : null
}

function localClientIds(input: TrustedIssuersInput, ssoActive: boolean): string[] | null {
  if (!ssoActive) return null
  const consoleClients = [CONSOLE_ASSISTANT_CLIENT_ID, CONSOLE_CHAT_CLIENT_ID]
  const exchanged = consoleExchangeClientIds(input.identityProvider)
  return sortedUnique([...consoleClients, ...exchanged])
}

function localEntry(input: TrustedIssuersInput, ssoActive: boolean): LocalIssuerEntry {
  return {
    kind: "local",
    issuer: input.localIssuer,
    audiences: [COMMUNITY_TOKEN_AUDIENCE],
    jwks: { keys: publicSigningKeys(input.localJwks.keys, input.warn) },
    tenantDirectoryId: null,
    tenantClaim: TENANT_CLAIM,
    userIdClaim: null,
    allowedClientIds: localClientIds(input, ssoActive),
    requireAuthTime: true,
  }
}

type EnterpriseParts = Pick<EnterpriseIssuerEntry, "discoveryUrl" | "audiences" | "requiredClaims">

function enterpriseParts(identityProvider: GatewayIdentityProvider, provider: string): EnterpriseParts | string {
  const derived = ProviderFactory.discoveryUrlFor({ ...identityProvider, provider })
  const discoveryUrl = derived ? safeDiscoveryUrl(derived) : null
  if (!discoveryUrl) return "discovery URL is missing or unsafe"
  const adminClientId = identityProvider.adminClientId.trim()
  const listed = sortedUnique([...identityProvider.agentClientIds, ...identityProvider.additionalAudiences])
  const audiences = listed.filter((audience) => audience !== adminClientId)
  if (audiences.length === 0) return "no agent client id or additional audience"
  if (!identityProvider.tenantDirectoryId?.trim()) return "a tenant directory id is required"
  return { discoveryUrl, audiences, requiredClaims: {} }
}

function enterpriseEntry(
  identityProvider: GatewayIdentityProvider,
  idpSuppliesAuthTime: boolean,
  warn: TrustedIssuerWarning,
): EnterpriseIssuerEntry | null {
  const provider = identityProvider.provider.trim().toLowerCase()
  const omit = (reason: string) => {
    warn(`identity provider omitted from gateway trust: ${reason}`, { provider })
    return null
  }
  const userIdClaim = identityProvider.claimUserId?.trim() || null
  if (userIdClaim && isMutableIdentityClaim(userIdClaim)) {
    return omit("the user id claim can be changed by the user")
  }
  const adminClientId = identityProvider.adminClientId.trim()
  if (
    [...identityProvider.agentClientIds, ...identityProvider.additionalAudiences].some(
      (id) => id.trim() === adminClientId,
    )
  ) {
    warn("admin console client id removed from gateway audiences", { provider })
  }
  const parts = enterpriseParts(identityProvider, provider)
  if (typeof parts === "string") return omit(parts)
  const candidate = TrustedIssuersDocument.EnterpriseIssuer.safeParse({
    kind: "enterprise",
    provider,
    ...parts,
    tenantDirectoryId: identityProvider.tenantDirectoryId?.trim() || null,
    tenantClaim: TENANT_CLAIM,
    userIdClaim,
    requireAuthTime: idpSuppliesAuthTime,
  })
  if (candidate.success) return candidate.data
  return omit(`invalid ${candidate.error.issues.map((issue) => issue.path.join(".")).join(",")}`)
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => ordinal(a, b))
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`
  }
  return JSON.stringify(value)
}

function absoluteTimeout(absoluteTimeoutHours: number | null, warn: TrustedIssuerWarning): number {
  if (absoluteTimeoutHours === null) return DEFAULT_ABSOLUTE_TIMEOUT_HOURS
  const parsed = TrustedIssuersDocument.SessionPolicy.shape.absoluteTimeoutHours.safeParse(absoluteTimeoutHours)
  if (parsed.success) return parsed.data
  warn("agent absolute timeout outside the gateway contract; the default applies", {})
  return DEFAULT_ABSOLUTE_TIMEOUT_HOURS
}

function sessionPolicy(absoluteTimeoutHours: number | null, warn: TrustedIssuerWarning): SessionPolicy {
  return { absoluteTimeoutHours: absoluteTimeout(absoluteTimeoutHours, warn) }
}

export function buildTrustedIssuers(input: TrustedIssuersInput): TrustedIssuersResponse {
  const ssoActive = isIdentityProviderActive(input.identityProvider)
  const enterprise =
    ssoActive && input.identityProvider && !exchangesAtConsole(input.identityProvider.provider)
      ? enterpriseEntry(input.identityProvider, input.idpSuppliesAuthTime, input.warn)
      : null
  const local = localEntry(input, ssoActive)
  const issuers = TrustedIssuerList.parse(enterprise ? [local, enterprise] : [local])
  const policy = sessionPolicy(input.absoluteTimeoutHours, input.warn)
  const device = input.devicePolicy ? { devicePolicy: GatewayDevicePolicy.parse(input.devicePolicy) } : {}
  const signingKeys = assertionKeys(input.consoleAssertionKeys ?? [], local.jwks.keys, input.warn)
  const assertion = signingKeys.length > 0 ? { consoleAssertionKeys: { keys: signingKeys } } : {}
  const logging = input.logging ? { logging: TrustedIssuersDocument.Logging.parse(input.logging) } : {}
  const revision = createHash("sha256")
    .update(canonicalJson({ issuers, sessionPolicy: policy, ...device, ...assertion, ...logging }))
    .digest("hex")
  return { revision, issuers, sessionPolicy: policy, ...device, ...assertion, ...logging }
}
