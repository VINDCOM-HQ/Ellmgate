export namespace AgentOidc {
  export type Config = {
    discoveryUrl: string
    clientId: string
    redirectUri: string
    scopes: string[]
    adminConsoleUrl: string
    tenantId?: string
    idpType?: string
    freshSignIn?: boolean
    tokenExchangeEndpoint?: string
  }

  export type TokenSet = {
    accessToken: string
    refreshToken: string
    idToken?: string
    expiresAt: number
    scope?: string
  }

  export type SignInCheck = { readonly nonce?: string; readonly startedAtSecs: number }

  export type DevicePrompt = {
    readonly userCode: string
    readonly verificationUri: string
    readonly verificationUriComplete: string | null
    readonly idpHost: string
    readonly expiresAtMs: number
    readonly reason: string
  }

  export type Pacer = {
    nowMs(): number
    pause(ms: number, signal?: AbortSignal): Promise<void>
  }

  export type DeviceLoginOptions = {
    readonly reason: string
    readonly onPrompt: (prompt: DevicePrompt) => void
    readonly signal?: AbortSignal
    readonly pacer?: Pacer
    readonly allowLoopbackHttp?: boolean
  }

  export type ProviderModule = {
    generateCodeVerifier(): string
    generateNonce(): string
    buildAuthUrl(config: Config, codeVerifier: string, state: string, nonce?: string): Promise<string>
    exchangeCode(config: Config, code: string, codeVerifier: string): Promise<TokenSet>
    verifySignIn(config: Config, tokens: TokenSet, check: SignInCheck): Promise<void>
    deviceLogin(config: Config, options: DeviceLoginOptions): Promise<TokenSet>
    refreshTokens(config: Config, previous: TokenSet): Promise<TokenSet>
    needsRefresh(tokenSet: TokenSet): boolean
  }
}
