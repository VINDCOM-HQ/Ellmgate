export type OidcIdpType = "entra" | "oidc" | "okta" | "auth0" | "keycloak" | "google"

export type OidcLoginEnv = Record<string, string | undefined>

export interface OidcProviderInfo {
  idpType: OidcIdpType
  clientId: string
  scopes: string[]
  discoveryUrl: string
}

export interface OidcAuthorizeConfig {
  idpType: OidcIdpType
  clientId: string
  authorizationEndpoint: string
  endSessionEndpoint: string | null
  scopes: string
}

export interface OidcNormalizedClaims {
  userId: string
  email: string
  displayName?: string
  groups: string[]
  tenantDirectoryId: string
  hasGroupOverage?: boolean
  groupsClaimComplete?: boolean
  clientId?: string
}

export interface OidcCompletedLogin {
  idpType: OidcIdpType
  idpToken: string
  idpTokenExp: number
  refreshToken: string | null
  normalized: OidcNormalizedClaims
}

export interface OidcCompleteCodeExchangeInput {
  env: OidcLoginEnv
  code: string
  codeVerifier?: string
  nonce: string
  redirectUri: string
  nowMs?: number
}

export interface OidcBearerClaims extends OidcNormalizedClaims {
  idpType: OidcIdpType
}

export interface OidcRefreshResult {
  idpToken: string
  idpTokenExp: number
  refreshToken: string | null
  rejected: boolean
}

export interface OidcSpaTokenResult {
  access_token?: unknown
  id_token?: unknown
  refresh_token?: unknown
  expires_in?: unknown
  token_type?: unknown
  scope?: unknown
}

export type OidcLoginErrorCode = "provider_not_configured"

export interface OidcLoginErrorInstance extends Error {
  readonly status: number
  readonly code?: OidcLoginErrorCode
}

export interface OidcLoginErrorConstructor {
  new (status: number, message: string, code?: OidcLoginErrorCode): OidcLoginErrorInstance
}

export interface EnterpriseOidcLoginContract {
  readonly OidcLoginError: OidcLoginErrorConstructor
  isSsoConfigured(env: OidcLoginEnv): boolean
  getProviderInfo(env: OidcLoginEnv): OidcProviderInfo
  getAuthorizeConfig(env: OidcLoginEnv): Promise<OidcAuthorizeConfig>
  completeOidcCodeExchange(input: OidcCompleteCodeExchangeInput): Promise<OidcCompletedLogin>
  verifyBearer(input: {
    env: OidcLoginEnv
    token: string
    clockSkewToleranceSecs?: number
    nowMs?: number
  }): Promise<OidcBearerClaims>
  verifyForAudiences(input: {
    env: OidcLoginEnv
    token: string
    audiences: readonly string[]
    clockSkewToleranceSecs?: number
    nowMs?: number
  }): Promise<Record<string, unknown>>
  refreshTokens(input: {
    env: OidcLoginEnv
    refreshToken: string
    idToken: string
    nowMs?: number
  }): Promise<OidcRefreshResult>
  exchangeSpaCode(input: {
    env: OidcLoginEnv
    code: string
    codeVerifier: string
    redirectUri: string
  }): Promise<OidcSpaTokenResult>
  refreshSpaTokens(input: { env: OidcLoginEnv; refreshToken: string }): Promise<OidcSpaTokenResult>
}

export interface EnterpriseOidcLoginModule {
  readonly EnterpriseOidcLogin: EnterpriseOidcLoginContract
}
