export interface TokenSet {
  accessToken: string
  refreshToken: string
  idToken?: string
  expiresAt: number
  scope?: string
}

export interface OidcConfig {
  discoveryUrl: string
  clientId: string
  scopes: string[]
  redirectUri: string
  idpType?: string
  tokenProxyBaseUrl?: string
  tokenExchangeEndpoint?: string
}
