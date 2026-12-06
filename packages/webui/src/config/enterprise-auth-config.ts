import type { OidcConfig } from "@/utils/oidc"
import { loadEnrollmentConfig } from "@/utils/enterprise-tokens"
import { fetchAuthMode } from "@/utils/community-auth"
import type { AuthMode } from "@vindcom/platform-core/auth/auth-mode"
import { resolveSsoDiscoveryUrl } from "@/config/sso-discovery-url"
import { WebuiSettings } from "./runtime-settings"
import { webuiLog } from "@/utils/client-log"

export const DEFAULT_SCOPES = ["openid", "profile", "email", "offline_access"]

export const DEFAULT_SCOPES_GOOGLE = ["openid", "profile", "email"]

function isGoogleOidc(idpType: string | undefined, discoveryUrl: string): boolean {
  const t = (idpType ?? "").toLowerCase()
  if (t === "google") return true
  const u = discoveryUrl.toLowerCase()
  return u.includes("google.com/")
}

const CONSOLE_TOKEN_EXCHANGE_PATH = "/api/oidc/token"

type ConsoleTokenRoutes = Pick<OidcConfig, "tokenProxyBaseUrl" | "tokenExchangeEndpoint">

function consoleTokenRoutes(
  idpType: string | undefined,
  discoveryUrl: string,
  adminConsoleUrl: string,
): ConsoleTokenRoutes {
  const base = adminConsoleUrl.replace(/\/$/, "")
  if (!base || !isGoogleOidc(idpType, discoveryUrl)) return {}
  return { tokenProxyBaseUrl: base, tokenExchangeEndpoint: `${base}${CONSOLE_TOKEN_EXCHANGE_PATH}` }
}

export function normalizeOidcScopesForIdp(
  idpType: string | undefined,
  discoveryUrl: string,
  scopesFromEnv: string[] | undefined,
): string[] {
  const raw =
    scopesFromEnv && scopesFromEnv.length > 0
      ? scopesFromEnv
      : isGoogleOidc(idpType, discoveryUrl)
        ? DEFAULT_SCOPES_GOOGLE
        : DEFAULT_SCOPES

  if (!isGoogleOidc(idpType, discoveryUrl)) return raw

  return raw.filter((s) => s.toLowerCase() !== "offline_access")
}

export interface ResolvedEnterpriseConfig {
  tenantId: string
  clientId: string
  adminConsoleUrl: string
  scopes: string[]
  discoveryUrl: string
  idpType?: string
  redirectUri: string
}

const PROVIDER_LABELS: Record<string, string> = {
  entra: "Microsoft Entra",
  google: "Google",
  okta: "Okta",
  auth0: "Auth0",
  keycloak: "Keycloak",
  oidc: "SSO",
}

export function providerLabelForIdpType(idpType: string | undefined): string {
  return PROVIDER_LABELS[idpType ?? "oidc"] ?? "SSO"
}

export function validateUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false
    if ((import.meta.env.PROD as boolean) && parsed.protocol !== "https:") {
      webuiLog.warn("admin console URL refused: HTTPS is required in production")
      return false
    }
    return true
  } catch {
    return false
  }
}

interface ResolvedSsoEnv {
  provider: string
  clientId: string
  tenantId: string
  domain: string
  discoveryUrl: string
  scopesParsed: string[] | undefined
  adminConsoleUrl: string
  redirectUri: string
}

function readSsoEnv(): ResolvedSsoEnv | null {
  const provider = WebuiSettings.read("VITE_ELLMGATE_SSO_PROVIDER") ?? ""
  const clientId = WebuiSettings.read("VITE_ELLMGATE_SSO_CLIENT_ID") ?? ""
  if (!provider || !clientId) return null

  const tenantId = WebuiSettings.read("VITE_ELLMGATE_SSO_TENANT_ID") ?? ""
  const domain = WebuiSettings.read("VITE_ELLMGATE_SSO_DOMAIN") ?? ""
  const explicitDiscovery = WebuiSettings.read("VITE_ELLMGATE_SSO_DISCOVERY_URL") ?? ""
  const discoveryUrl = resolveSsoDiscoveryUrl({ provider, explicit: explicitDiscovery, tenantId, domain })
  if (!discoveryUrl) return null

  const scopesEnv = WebuiSettings.read("VITE_ELLMGATE_SSO_SCOPES") ?? ""
  return {
    provider,
    clientId,
    tenantId,
    domain,
    discoveryUrl,
    scopesParsed: scopesEnv ? scopesEnv.split(" ").filter(Boolean) : undefined,
    adminConsoleUrl: WebuiSettings.read("VITE_ELLMGATE_ADMIN_CONSOLE_URL") ?? "",
    redirectUri: WebuiSettings.read("VITE_ELLMGATE_REDIRECT_URI") ?? `${window.location.origin}/auth/callback`,
  }
}

export function resolveEnterpriseConfig(): ResolvedEnterpriseConfig | null {
  const sso = readSsoEnv()
  if (sso && sso.adminConsoleUrl) {
    if (!validateUrl(sso.adminConsoleUrl)) return null
    return {
      tenantId: sso.tenantId,
      clientId: sso.clientId,
      adminConsoleUrl: sso.adminConsoleUrl,
      scopes: normalizeOidcScopesForIdp(sso.provider, sso.discoveryUrl, sso.scopesParsed),
      discoveryUrl: sso.discoveryUrl,
      idpType: sso.provider,
      redirectUri: sso.redirectUri,
    }
  }

  const cached = loadEnrollmentConfig()
  if (cached?.adminConsoleUrl && cached?.discoveryUrl && cached?.clientId) {
    if (!validateUrl(cached.adminConsoleUrl)) return null
    const enrolledScopes = cached.scopes ? cached.scopes.split(" ").filter(Boolean) : undefined
    return {
      tenantId: cached.tenantId,
      clientId: cached.clientId,
      adminConsoleUrl: cached.adminConsoleUrl,
      scopes: normalizeOidcScopesForIdp(cached.idpType, cached.discoveryUrl, enrolledScopes),
      discoveryUrl: cached.discoveryUrl,
      idpType: cached.idpType,
      redirectUri: cached.redirectUri ?? `${window.location.origin}/auth/callback`,
    }
  }

  return null
}

export function toOidcConfig(config: ResolvedEnterpriseConfig): OidcConfig {
  return {
    discoveryUrl: config.discoveryUrl,
    clientId: config.clientId,
    scopes: config.scopes,
    redirectUri: config.redirectUri,
    idpType: config.idpType,
    ...consoleTokenRoutes(config.idpType, config.discoveryUrl, config.adminConsoleUrl),
  }
}

function resolveOidcParamsFromEnv(): OidcConfig | null {
  const sso = readSsoEnv()
  if (!sso) return null

  return {
    discoveryUrl: sso.discoveryUrl,
    clientId: sso.clientId,
    scopes: normalizeOidcScopesForIdp(sso.provider, sso.discoveryUrl, sso.scopesParsed),
    redirectUri: sso.redirectUri,
    idpType: sso.provider,
    ...consoleTokenRoutes(sso.provider, sso.discoveryUrl, sso.adminConsoleUrl),
  }
}

function resolveOidcParamsFromCache(): OidcConfig | null {
  const cached = loadEnrollmentConfig()
  if (!cached?.discoveryUrl || !cached?.clientId) return null

  const enrolledScopes = cached.scopes ? cached.scopes.split(" ").filter(Boolean) : undefined
  return {
    discoveryUrl: cached.discoveryUrl,
    clientId: cached.clientId,
    scopes: normalizeOidcScopesForIdp(cached.idpType, cached.discoveryUrl, enrolledScopes),
    redirectUri: cached.redirectUri ?? `${window.location.origin}/auth/callback`,
    idpType: cached.idpType,
    ...consoleTokenRoutes(cached.idpType, cached.discoveryUrl, cached.adminConsoleUrl),
  }
}

export function resolveOidcConfigForCallback(): OidcConfig | null {
  return resolveOidcParamsFromEnv() ?? resolveOidcParamsFromCache()
}

export type LoginPlan =
  | { mode: "community"; signal: AuthMode.Signal }
  | { mode: "enterprise"; config: ResolvedEnterpriseConfig }
  | { mode: "not-configured" }

function envAdminConsoleUrl(): string {
  return WebuiSettings.read("VITE_ELLMGATE_ADMIN_CONSOLE_URL") ?? ""
}

export async function resolveLoginPlan(): Promise<LoginPlan> {
  const enterprise = resolveEnterpriseConfig()
  const adminConsoleUrl = enterprise?.adminConsoleUrl || envAdminConsoleUrl()

  if (adminConsoleUrl && validateUrl(adminConsoleUrl)) {
    const signal = await fetchAuthMode(adminConsoleUrl)
    if (signal && signal.mode === "local" && signal.localLoginEnabled) {
      return { mode: "community", signal }
    }
  }

  if (enterprise) return { mode: "enterprise", config: enterprise }
  return { mode: "not-configured" }
}
