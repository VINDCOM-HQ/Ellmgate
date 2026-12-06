import type { OidcConfig, TokenSet } from "../auth/webui-types"

export interface EnterpriseWebuiOidcModule {
  buildAuthUrl(config: OidcConfig): Promise<{ url: string; codeVerifier: string; state: string }>
  exchangeCode(config: OidcConfig, code: string, codeVerifier: string): Promise<TokenSet>
  refreshTokens(config: OidcConfig, refreshToken: string): Promise<TokenSet>
}
