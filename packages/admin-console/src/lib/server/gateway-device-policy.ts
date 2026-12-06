import { TrustedIssuersDocument } from "@vindcom/platform-core/internal-api/trusted-issuers"
import { CommunityClient } from "@vindcom/platform-core/auth/community-clients"
import { CONSOLE_ASSISTANT_CLIENT_ID, CONSOLE_CHAT_CLIENT_ID } from "./console-client-ids"
import type { UserKeyPolicy } from "./enrollment/user-key-policy"
import { isIdentityProviderActive, type GatewayIdentityProvider } from "./identity-provider-types"
import { exchangesAtConsole } from "./token-exchange-providers"

const WEBUI_COMMUNITY_CLIENT_ID: CommunityClient.Id = "ellmgate-webui"

const ordinal = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

export const FIRST_PARTY_BROWSER_CLIENT_IDS: readonly string[] = Object.freeze(
  [CONSOLE_ASSISTANT_CLIENT_ID, CONSOLE_CHAT_CLIENT_ID, WEBUI_COMMUNITY_CLIENT_ID].sort(ordinal),
)

export const NATIVE_CLIENT_IDS: readonly string[] = Object.freeze(
  CommunityClient.ALL.filter((id) => id !== WEBUI_COMMUNITY_CLIENT_ID),
)

export const RESERVED_CLIENT_IDS: readonly string[] = Object.freeze(
  [...new Set([...FIRST_PARTY_BROWSER_CLIENT_IDS, ...CommunityClient.ALL])].sort(ordinal),
)

export const ExemptClient = TrustedIssuersDocument.ExemptClient
export type ExemptClient = TrustedIssuersDocument.ExemptClient

export const GATEWAY_POLICY_MODES = TrustedIssuersDocument.GATEWAY_POLICY_MODES

export const GatewayDevicePolicy = TrustedIssuersDocument.DevicePolicy
export type GatewayDevicePolicy = TrustedIssuersDocument.DevicePolicy

export type EnterpriseWebuiStatus = "not_configured" | "exempt" | "missing"

type WebuiSource = Pick<
  GatewayIdentityProvider,
  "enabled" | "provider" | "adminClientId" | "agentClientIds" | "webuiClientId"
> & { readonly additionalAudiences?: readonly string[] }

const folded = (value: string): string => value.trim().toLowerCase()

export function collidesWithReserved(clientId: string): boolean {
  return RESERVED_CLIENT_IDS.some((reserved) => folded(reserved) === folded(clientId))
}

export function isSharedWebuiClientId(
  identityProvider: {
    readonly adminClientId: string
    readonly agentClientIds: readonly string[]
    readonly additionalAudiences?: readonly string[]
  },
  webuiClientId: string,
): boolean {
  const others = [
    identityProvider.adminClientId,
    ...identityProvider.agentClientIds,
    ...(identityProvider.additionalAudiences ?? []),
    ...RESERVED_CLIENT_IDS,
  ]
  return others.some((id) => folded(id) === folded(webuiClientId))
}

export function webuiClientIdOf(identityProvider: WebuiSource | null): string | null {
  if (!identityProvider || !isIdentityProviderActive(identityProvider)) return null
  const webui = identityProvider.webuiClientId?.trim()
  if (!webui || !TrustedIssuersDocument.ClientId.safeParse(webui).success) return null
  return isSharedWebuiClientId(identityProvider, webui) ? null : webui
}

export function enterpriseWebuiStatus(identityProvider: WebuiSource | null): EnterpriseWebuiStatus {
  if (!identityProvider || !isIdentityProviderActive(identityProvider)) return "not_configured"
  return webuiClientIdOf(identityProvider) ? "exempt" : "missing"
}

export function exemptBrowserClients(identityProvider: WebuiSource | null): ExemptClient[] {
  const local = FIRST_PARTY_BROWSER_CLIENT_IDS.map((clientId) => ({ issuer: "local" as const, clientId }))
  const webui = webuiClientIdOf(identityProvider)
  if (!webui) return local
  const issuer = exchangesAtConsole(identityProvider?.provider) ? ("local" as const) : ("enterprise" as const)
  return [...local, { issuer, clientId: webui }]
}

export function gatewayDevicePolicy(
  policy: UserKeyPolicy,
  identityProvider: WebuiSource | null = null,
): GatewayDevicePolicy | null {
  const mode = policy.requireEnrolledDeviceMode
  if (mode === "off") return null
  return GatewayDevicePolicy.parse({
    mode,
    attestationMaxAgeHours: policy.attestationMaxAgeHours,
    exemptClients: exemptBrowserClients(identityProvider),
  })
}
