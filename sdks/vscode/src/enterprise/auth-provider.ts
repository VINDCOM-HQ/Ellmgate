import * as vscode from "vscode"
import type { SignInMethod } from "./audit-bridge"
import type { EnterpriseAuthConfig, TokenSet } from "./types"
import { parseJwtClaims } from "./gate"
import { OidcAuthProvider } from "@vindcom/enterprise-core/oidc/oidc-auth-provider"
import { resolveFlowSetting, signIn } from "./sign-in-flow"
import { ReleasePolicy } from "./release-policy"
import { showDeviceCode } from "./device-sign-in-ui"
import type { AgentOidc } from "@vindcom/platform-core/enterprise-contracts/agent-oidc-provider"
import { bearerFor } from "@vindcom/platform-core/auth/bearer"
import { CommunitySignIn } from "./community-sign-in"
import { AUTH_PROVIDER_ID, authProviderLabel } from "./auth-provider-identity"
import { extensionLog } from "./extension-log"
import { SignInFailure } from "./sign-in-failure"

const SECRETS_TOKEN_KEY = "ellmgate.enterprise.tokens"
const SESSION_TAG_KEY = "ellmgate.enterprise.sessionTag"
const DEFAULT_REDIRECT_URI = "http://127.0.0.1:19284/auth/callback"

export class EllmgateAuthProvider implements vscode.AuthenticationProvider, vscode.Disposable {
  private readonly _onDidChangeSessions =
    new vscode.EventEmitter<vscode.AuthenticationProviderAuthenticationSessionsChangeEvent>()
  readonly onDidChangeSessions = this._onDidChangeSessions.event

  private readonly _disposables: vscode.Disposable[] = []
  private _currentSession: vscode.AuthenticationSession | null = null
  private _freshSignIn = false
  private _lastSignInWasFresh = false
  private _interactiveHandOffPending = false

  constructor(
    private readonly _context: vscode.ExtensionContext,
    private readonly _authConfig: EnterpriseAuthConfig,
    private readonly _build: ReleasePolicy.Build,
    private readonly _onAccountsSignIn: (tokens: TokenSet) => Promise<void> = async () => undefined,
  ) {
    this._disposables.push(
      vscode.authentication.registerAuthenticationProvider(
        AUTH_PROVIDER_ID,
        authProviderLabel(_authConfig.idpType),
        this,
        {
          supportsMultipleAccounts: false,
        },
      ),
    )
  }

  dispose(): void {
    this._onDidChangeSessions.dispose()
    for (const d of this._disposables) {
      d.dispose()
    }
  }

  async getSessions(): Promise<vscode.AuthenticationSession[]> {
    const tokens = await this._readStoredTokens()
    if (!tokens) return []

    const session = this._tokensToSession(tokens)
    this._currentSession = session
    return [session]
  }

  async createSession(_scopes: string[]): Promise<vscode.AuthenticationSession> {
    const tokens = await this._runSignIn()
    const session = await this.acceptSignIn(tokens)
    await this._onAccountsSignIn(tokens)
    return session
  }

  private _lastSignInMethod: SignInMethod = "pkce"

  lastSignInMethod(): SignInMethod {
    return this._isCommunity() ? "password" : this._lastSignInMethod
  }

  async signInInBrowser(): Promise<TokenSet> {
    this._lastSignInMethod = "pkce"
    const tokens = await this._runEnterpriseSignIn()
    await this.acceptSignIn(tokens)
    return tokens
  }

  async acceptSignIn(tokens: TokenSet): Promise<vscode.AuthenticationSession> {
    this._interactiveHandOffPending = true
    await this._writeTokens(tokens)

    const isNew = !this._currentSession
    const session = this._tokensToSession(tokens)
    this._currentSession = session

    this._onDidChangeSessions.fire({
      added: isNew ? [session] : [],
      removed: [],
      changed: isNew ? [] : [session],
    })

    return session
  }

  usesPasswordSignIn(): boolean {
    return this._isCommunity()
  }

  communityConfig(): CommunitySignIn.Config {
    return this._communityConfig()
  }

  async removeSession(sessionId: string): Promise<void> {
    await this._context.secrets.delete(SECRETS_TOKEN_KEY)

    if (this._currentSession?.id === sessionId) {
      const removed = this._currentSession
      this._currentSession = null
      this._onDidChangeSessions.fire({
        added: [],
        removed: [removed],
        changed: [],
      })
    }
  }

  async readStoredTokens(): Promise<TokenSet | null> {
    return this._readStoredTokens()
  }

  async clearStoredTokens(): Promise<void> {
    await this._context.secrets.delete(SECRETS_TOKEN_KEY)
    const removed = this._currentSession
    this._currentSession = null
    if (removed) this._onDidChangeSessions.fire({ added: [], removed: [removed], changed: [] })
  }

  async clearIfPreviousLaunch(): Promise<void> {
    const tag = this._context.globalState.get<string>(SESSION_TAG_KEY)
    if (tag === vscode.env.sessionId) return
    await this.clearStoredTokens()
  }

  async writeTokens(tokens: TokenSet): Promise<void> {
    await this._writeTokens(tokens)

    const session = this._tokensToSession(tokens)
    const isNew = !this._currentSession
    this._currentSession = session

    this._onDidChangeSessions.fire({
      added: isNew ? [session] : [],
      removed: [],
      changed: isNew ? [] : [session],
    })
  }

  async silentRefresh(): Promise<TokenSet | null> {
    const stored = await this._readStoredTokens()
    if (!stored?.refreshToken) return null

    try {
      if (!OidcAuthProvider.needsRefresh(stored)) return stored
      const refreshed = await this.refreshTokens(stored)
      const merged: TokenSet = {
        ...refreshed,
        idToken: refreshed.idToken ?? stored.idToken,
      }
      await this.writeTokens(merged)
      return merged
    } catch (error) {
      extensionLog().warn("silent token refresh failed", { errorName: SignInFailure.logLabel(error) })
      return null
    }
  }

  needsRefresh(tokens: TokenSet): boolean {
    return OidcAuthProvider.needsRefresh(tokens)
  }

  refreshTokens(previous: TokenSet): Promise<TokenSet> {
    if (this._isCommunity()) return CommunitySignIn.refresh(this._communityConfig(), previous)
    return OidcAuthProvider.refreshTokens(this._buildConfig(), previous)
  }

  private _isCommunity(): boolean {
    return CommunitySignIn.isCommunity(this._authConfig.idpType)
  }

  private _communityConfig(): CommunitySignIn.Config {
    return {
      issuer: this._authConfig.issuer ?? this._authConfig.adminConsoleUrl,
      clientId: this._authConfig.clientId,
      scopes: this._authConfig.scopes,
      allowLoopbackHttp: ReleasePolicy.allowsLoopbackHttp(this._build),
    }
  }

  private _runSignIn(): Promise<TokenSet> {
    return this._isCommunity() ? this._runCommunitySignIn() : this._runEnterpriseSignIn()
  }

  private async _runCommunitySignIn(): Promise<TokenSet> {
    return CommunitySignIn.signIn(this._communityConfig(), { input: showSignInInput })
  }

  private async _runEnterpriseSignIn(): Promise<TokenSet> {
    const config = this._buildConfig()
    const configured = vscode.workspace.getConfiguration("ellmgate").inspect<unknown>("signInFlow")?.globalValue
    const setting = resolveFlowSetting(configured, ReleasePolicy.signInFlowEnvironment(this._build, process.env))

    return vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Signing in to ${this._authConfig.adminConsoleUrl}`,
        cancellable: true,
      },
      async (progress, cancellationToken) => {
        const controller = new AbortController()
        cancellationToken.onCancellationRequested(() => controller.abort())
        const prompts: vscode.Disposable[] = []
        try {
          return await signIn(config, {
            setting,
            oidc: OidcAuthProvider,
            signal: controller.signal,
            openBrowser: async (url: string) => vscode.env.openExternal(vscode.Uri.parse(url, true)),
            externalRedirect: async (local: string) =>
              (await vscode.env.asExternalUri(vscode.Uri.parse(local, true))).toString(true),
            onDevicePrompt: (prompt) => {
              this._lastSignInMethod = "device_code"
              prompts.push(showDeviceCode(prompt, progress))
            },
          })
        } finally {
          for (const prompt of prompts) prompt.dispose()
        }
      },
    )
  }

  private _buildConfig(): AgentOidc.Config {
    return {
      discoveryUrl: this._authConfig.discoveryUrl ?? "",
      clientId: this._authConfig.clientId,
      redirectUri: this._authConfig.redirectUri ?? DEFAULT_REDIRECT_URI,
      scopes: this._authConfig.scopes,
      adminConsoleUrl: this._authConfig.adminConsoleUrl,
      tenantId: this._authConfig.tenantId || undefined,
      idpType: this._authConfig.idpType,
      freshSignIn: this._freshSignIn,
      ...(this._authConfig.tokenExchangeEndpoint
        ? { tokenExchangeEndpoint: this._authConfig.tokenExchangeEndpoint }
        : {}),
    }
  }

  private async _readStoredTokens(): Promise<TokenSet | null> {
    try {
      const raw = await this._context.secrets.get(SECRETS_TOKEN_KEY)
      if (!raw) return null
      const parsed: unknown = JSON.parse(raw)
      if (!isValidTokenSet(parsed)) return null
      return parsed
    } catch (error) {
      extensionLog().warn("stored token read failed", { errorName: SignInFailure.logLabel(error) })
      return null
    }
  }

  requireFreshSignIn(): void {
    this._freshSignIn = true
  }

  markInteractiveSignIn(): void {
    this._interactiveHandOffPending = true
  }

  takeInteractiveHandOff(): boolean {
    const pending = this._interactiveHandOffPending
    this._interactiveHandOffPending = false
    return pending
  }

  lastSignInWasFresh(): boolean {
    return this._lastSignInWasFresh
  }

  private async _writeTokens(tokens: TokenSet): Promise<void> {
    this._lastSignInWasFresh = this._freshSignIn
    this._freshSignIn = false
    await this._context.secrets.store(SECRETS_TOKEN_KEY, JSON.stringify(tokens))
    await this._context.globalState.update(SESSION_TAG_KEY, vscode.env.sessionId)
  }

  private _tokensToSession(tokens: TokenSet): vscode.AuthenticationSession {
    const claims = tokens.idToken ? parseJwtClaims(tokens.idToken) : null
    return {
      id: claims?.oid ?? claims?.sub ?? "ellmgate-session",
      accessToken: bearerFor(tokens),
      account: {
        id: claims?.oid ?? claims?.sub ?? "unknown",
        label: claims?.preferred_username ?? claims?.email ?? "Enterprise User",
      },
      scopes: this._authConfig.scopes,
    }
  }
}

export async function showSignInInput(request: CommunitySignIn.InputRequest): Promise<string | undefined> {
  const validate = request.validate
  return vscode.window.showInputBox({
    title: request.title,
    prompt: request.prompt,
    password: request.password,
    value: request.value,
    ignoreFocusOut: true,
    validateInput: validate ? (value: string) => validate(value) : undefined,
  })
}

function isValidTokenSet(obj: unknown): obj is TokenSet {
  if (typeof obj !== "object" || obj === null) return false
  const t = obj as Record<string, unknown>
  return (
    typeof t.accessToken === "string" &&
    typeof t.refreshToken === "string" &&
    typeof t.expiresAt === "number" &&
    (t.idToken === undefined || typeof t.idToken === "string")
  )
}
