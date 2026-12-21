import * as vscode from "vscode"
import os from "os"

import { EngineProvision } from "@vindcom/platform-core/enrollment/engine-provision"
import type { EngineSignInSettings } from "@vindcom/platform-core/auth/engine-sign-in-settings"
import { bearerFor } from "@vindcom/platform-core/auth/bearer"
import { CommunityToken } from "@vindcom/platform-core/auth/community-token"
import { OidcAuthProvider } from "@vindcom/enterprise-core/oidc/oidc-auth-provider"
import type { EngineStatusUpdate } from "./engine-status"
import { LicenseChecker } from "@vindcom/platform-core/usage/license-checker"
import { Reauthentication } from "@vindcom/platform-core/auth/reauthentication"
import { handleReauthentication } from "../panel/session-expiry"
import { refreshEndReason } from "../panel/agent-auth-runtime"

import { EllmgateAuthProvider } from "./auth-provider"
import { extensionLog } from "./extension-log"
import { processSessionVault, removeLegacySavedSession } from "./session-vault"
import { ReleasePolicy, type LaunchSetting } from "./release-policy"
import { SignInConfig } from "./sign-in-config"
import { SignInFailure } from "./sign-in-failure"
import { ClientAudit } from "./client-audit"
import { recordSignIn } from "./audit-bridge"
import { AccountSwitch } from "./account-switch"
import type { CommunitySignIn } from "./community-sign-in"
import type {
  EnterpriseAuthConfig,
  EnterpriseState,
  BootstrapContext,
  LicenseState,
  SyncStatus,
  TokenSet,
} from "./types"

const TOKEN_REFRESH_INTERVAL_MS = 4 * 60 * 1000
const UNAUTHORIZED_REFRESH_DEBOUNCE_MS = 500
const MAX_CONSECUTIVE_REFRESH_FAILURES = 3
const TOKEN_REFRESH_FAST_RETRY_BASE_MS = 15_000
const TOKEN_REFRESH_MAX_RETRY_MS = TOKEN_REFRESH_INTERVAL_MS

let _authProvider: EllmgateAuthProvider | null = null
let _authConfig: EnterpriseAuthConfig | null = null
let _currentBearerToken: string = ""
let _refreshTimer: ReturnType<typeof setTimeout> | null = null
let _consecutiveRefreshFailures = 0

const _onTokenRefreshed = new vscode.EventEmitter<string>()
const _onConfigUpdated = new vscode.EventEmitter<void>()
const _onLicenseUpdated = new vscode.EventEmitter<LicenseState>()
const _onSyncStatusChanged = new vscode.EventEmitter<SyncStatus>()
const _onReauthRequired = new vscode.EventEmitter<void>()
const _onSignInRequested = new vscode.EventEmitter<void>()
const _onSignedInElsewhere = new vscode.EventEmitter<EnterpriseState>()
const _onAccountSwitched = new vscode.EventEmitter<EnterpriseState>()

export const onTokenRefreshed = _onTokenRefreshed.event
const _onIdpRefused = new vscode.EventEmitter<void>()
export const onIdpRefused = _onIdpRefused.event
export const onConfigUpdated = _onConfigUpdated.event
export const onLicenseUpdated = _onLicenseUpdated.event
export const onSyncStatusChanged = _onSyncStatusChanged.event
export const onReauthRequired = _onReauthRequired.event
export const onSignInRequested = _onSignInRequested.event
export const onSignedInElsewhere = _onSignedInElsewhere.event
export const onAccountSwitched = _onAccountSwitched.event

let _signInRequired = false
let _signedInSubject: string | null = null

export type SignInPrompt = { readonly method: "password" | "browser" }

export function signInRequired(): SignInPrompt | null {
  if (!_signInRequired || !_authConfig || !_authProvider) return null
  return { method: signInMethod(_authProvider.usesPasswordSignIn()) }
}

function signInMethod(usesPassword: boolean): SignInPrompt["method"] {
  if (usesPassword) return "password"
  return "browser"
}

export function passwordSignInConfig(): CommunitySignIn.Config | null {
  if (!_signInRequired || !_authProvider?.usesPasswordSignIn()) return null
  return _authProvider.communityConfig()
}

export type GateOptions = {
  readonly build: ReleasePolicy.Build
  readonly signInSettings: () => Promise<EngineSignInSettings.Result>
}

export type SettingsFailure = EngineSignInSettings.Code | "settings_refused"

export type GateOutcome =
  | { readonly kind: "signed_in"; readonly state: EnterpriseState }
  | { readonly kind: "sign_in_required" }
  | { readonly kind: "unconfigured"; readonly failure: SettingsFailure }

function releaseAuthProvider(context: vscode.ExtensionContext): void {
  const previous = _authProvider
  _authProvider = null
  if (!previous) return
  previous.dispose()
  const index = context.subscriptions.indexOf(previous)
  if (index >= 0) context.subscriptions.splice(index, 1)
}

export async function initialize(context: vscode.ExtensionContext, options: GateOptions): Promise<GateOutcome> {
  _signInRequired = false
  _signedInSubject = null
  _authConfig = null
  releaseAuthProvider(context)
  await removeLegacySavedSession(context, (step, error) =>
    extensionLog().warn("legacy saved session removal failed", { step, errorName: SignInFailure.logLabel(error) }),
  )

  const config = await readConfig(options)
  if (!config.ok) return { kind: "unconfigured", failure: config.failure }

  _authConfig = config.value
  _authProvider = new EllmgateAuthProvider(config.value, options.build, (tokens) => acceptAccountsSignIn(tokens))
  context.subscriptions.push(_authProvider)

  const tokens = await resolveTokens()
  if (!tokens) {
    _signInRequired = true
    return { kind: "sign_in_required" }
  }

  const state = await finalizeAuth(config.value, tokens)
  if (!state) {
    _signInRequired = true
    return { kind: "sign_in_required" }
  }
  _signedInSubject = state.bootstrap.userObjectId
  return { kind: "signed_in", state }
}

export async function signIn(): Promise<EnterpriseState | null> {
  if (!_signInRequired || !_authProvider || !_authConfig) return null
  const tokens = await signInInBrowser(_authProvider)
  return tokens ? completeSignIn(_authConfig, tokens) : null
}

export async function completePasswordSignIn(tokens: TokenSet): Promise<EnterpriseState | null> {
  if (!_signInRequired || !_authProvider || !_authConfig) return null
  await _authProvider.acceptSignIn(tokens)
  return completeSignIn(_authConfig, tokens)
}

async function completeSignIn(config: EnterpriseAuthConfig, tokens: TokenSet): Promise<EnterpriseState | null> {
  const state = await finalizeAuth(config, tokens)
  if (!state) return null
  _signInRequired = false
  _consecutiveRefreshFailures = 0
  const previous = _signedInSubject
  _signedInSubject = state.bootstrap.userObjectId
  recordSignIn(state, _authProvider?.lastSignInMethod() ?? "pkce")
  if (AccountSwitch.isSwitch(previous, state.bootstrap.userObjectId)) _onAccountSwitched.fire(state)
  _onTokenRefreshed.fire(state.accessToken)
  return state
}

async function signInInBrowser(provider: EllmgateAuthProvider): Promise<TokenSet | null> {
  if (provider.usesPasswordSignIn()) return null
  try {
    return await provider.signInInBrowser()
  } catch (error) {
    ClientAudit.record("login_failure", SignInFailure.auditReason(error))
    const shown = SignInFailure.text(error)
    if (shown) void vscode.window.showErrorMessage(shown)
    return null
  }
}

async function acceptAccountsSignIn(tokens: TokenSet): Promise<void> {
  if (!_signInRequired || !_authConfig) return
  const state = await completeSignIn(_authConfig, tokens)
  if (state) _onSignedInElsewhere.fire(state)
}

export function requestSignIn(): void {
  if (!_authConfig) return
  _signInRequired = true
  _onSignInRequested.fire()
}

function bootstrapFromToken(token: string | undefined): BootstrapContext {
  const claims = token ? parseJwtClaims(token) : null
  return {
    userObjectId: claims?.oid ?? claims?.sub ?? "",
    userEmail: claims?.email ?? claims?.preferred_username ?? claims?.upn ?? "",
    userDisplayName: claims?.name ?? "",
  }
}

async function finalizeAuth(config: EnterpriseAuthConfig, tokens: TokenSet): Promise<EnterpriseState | null> {
  const bearer = bearerFor(tokens)
  _currentBearerToken = bearer

  const bootstrap = bootstrapFromToken(tokens.idToken)
  const hostname = os.hostname()

  const state: EnterpriseState = {
    authConfig: config,
    adminConsoleUrl: config.adminConsoleUrl,
    tenantId: config.tenantId,
    accessToken: bearer,
    userEmail: bootstrap.userEmail,
    userDisplayName: bootstrap.userDisplayName,
    hostname,
    bootstrap,
  }

  scheduleTokenRefresh(TOKEN_REFRESH_INTERVAL_MS)
  return state
}

export function applyProvisionVerdict(verdict: EngineProvision.Verdict): void {
  _onSyncStatusChanged.fire(verdict.kind === "ready" ? "synced" : "error")
  if (verdict.kind === "ready") _onConfigUpdated.fire()
  if (verdict.kind === "blocked" && verdict.reason === "revoked") void endSession()
}

export async function endSession(): Promise<void> {
  ClientAudit.record("logout", "signed_out")
  await releaseSession()
}

export async function releaseSession(): Promise<void> {
  if (_refreshTimer) {
    clearTimeout(_refreshTimer)
    _refreshTimer = null
  }
  _currentBearerToken = ""
  const provider = _authProvider
  if (!provider) {
    processSessionVault.forget()
    return
  }
  await provider.endSession().catch(() => processSessionVault.forget())
}

export async function requireReauthentication(
  code: Reauthentication.Code = Reauthentication.SESSION_EXPIRED,
): Promise<void> {
  ClientAudit.record("token_refresh_failure", code)
  if (_refreshTimer) {
    clearTimeout(_refreshTimer)
    _refreshTimer = null
  }
  await handleReauthentication(code, _authProvider?.lastSignInWasFresh() ?? false, {
    dropBearer: () => {
      _currentBearerToken = ""
    },
    forgetSession: async () => {
      _authProvider?.forgetSession()
    },
    requireFreshSignIn: () => _authProvider?.requireFreshSignIn(),
    askToSignIn: () => _onReauthRequired.fire(),
    explainSignInNotAccepted: (message) => void vscode.window.showErrorMessage(message, { modal: true }),
  })
}

export function notifyConfigUpdated(): void {
  _onConfigUpdated.fire()
  _onSyncStatusChanged.fire("synced")
}

export async function cleanup(): Promise<void> {
  if (_refreshTimer) {
    clearTimeout(_refreshTimer)
    _refreshTimer = null
  }

  _onTokenRefreshed.dispose()
  _onIdpRefused.dispose()
  _onConfigUpdated.dispose()
  _onLicenseUpdated.dispose()
  _onSyncStatusChanged.dispose()
  _onReauthRequired.dispose()
  _onSignInRequested.dispose()
  _onSignedInElsewhere.dispose()
  _onAccountSwitched.dispose()
}

export function applyEngineStatus(update: EngineStatusUpdate): void {
  if (!update.license) return
  LicenseChecker.updateFromHeartbeat(update.license)
  _onLicenseUpdated.fire(update.license)
}

export function getCurrentToken(): string {
  return _currentBearerToken
}

export function takeInteractiveHandOff(): boolean {
  return _authProvider?.takeInteractiveHandOff() ?? false
}

export type RuntimeHandOff = { readonly bearer: string; readonly authenticatedAt?: string }

export async function getRuntimeHandOff(): Promise<RuntimeHandOff | undefined> {
  if (!_authProvider) return undefined
  const tokens = _authProvider.currentTokens()
  if (!tokens) return undefined
  const authenticatedAt = tokens.idToken
    ? Reauthentication.authenticatedAtOf(parseJwtClaims(tokens.idToken))
    : undefined
  return { bearer: bearerFor(tokens), authenticatedAt }
}

export function readLaunchSetting(key: LaunchSetting): string | undefined {
  return vscode.workspace.getConfiguration("ellmgate").get<string>(key)
}

type ConfigRead =
  | { readonly ok: true; readonly value: EnterpriseAuthConfig }
  | { readonly ok: false; readonly failure: SettingsFailure }

async function readConfig(options: GateOptions): Promise<ConfigRead> {
  const settings = await options
    .signInSettings()
    .catch((): EngineSignInSettings.Result => ({ ok: false, code: "engine_unreachable" }))
  if (!settings.ok) return { ok: false, failure: settings.code }
  const config = SignInConfig.fromSettings(settings.value, options.build)
  return config ? { ok: true, value: config } : { ok: false, failure: "settings_refused" }
}

async function resolveTokens(): Promise<TokenSet | null> {
  if (!_authProvider) return null

  const cached = _authProvider.currentTokens()

  if (cached) {
    if (_authProvider.needsRefresh(cached)) {
      const refreshed = await _authProvider.silentRefresh()
      if (refreshed) return refreshed
    } else {
      return cached
    }
  }

  return null
}

function scheduleTokenRefresh(intervalMs: number): void {
  if (_refreshTimer) clearTimeout(_refreshTimer)
  _refreshTimer = setTimeout(() => doRefreshAndSchedule(), intervalMs)
}

async function doRefreshAndSchedule(): Promise<void> {
  if (!_authProvider || !_authConfig) return

  try {
    const tokens = _authProvider.currentTokens()
    if (!tokens) {
      _onReauthRequired.fire()
      return
    }

    if (!_authProvider.needsRefresh(tokens)) {
      _consecutiveRefreshFailures = 0
      scheduleTokenRefresh(TOKEN_REFRESH_INTERVAL_MS)
      return
    }

    const refreshed = await _authProvider.refreshTokens(tokens)
    const merged: TokenSet = { ...refreshed, idToken: refreshed.idToken ?? tokens.idToken }

    if (!_authProvider.replaceTokens(tokens, merged)) return

    const newBearer = bearerFor(merged)
    _currentBearerToken = newBearer

    _onTokenRefreshed.fire(newBearer)
    _consecutiveRefreshFailures = 0
    scheduleTokenRefresh(TOKEN_REFRESH_INTERVAL_MS)
  } catch (e) {
    _consecutiveRefreshFailures++

    const isUnrecoverable =
      e instanceof OidcAuthProvider.TokenEndpointRejected ||
      e instanceof OidcAuthProvider.TokenResponseInvalid ||
      e instanceof CommunityToken.RefreshRejected

    if (refreshEndReason(_authConfig?.idpType === "local" ? "community" : "enterprise", e) === "idp_refused")
      _onIdpRefused.fire()
    if (isUnrecoverable || _consecutiveRefreshFailures >= MAX_CONSECUTIVE_REFRESH_FAILURES) {
      _onReauthRequired.fire()
      return
    }

    const backoff = Math.min(
      TOKEN_REFRESH_FAST_RETRY_BASE_MS * Math.pow(2, _consecutiveRefreshFailures - 1),
      TOKEN_REFRESH_MAX_RETRY_MS,
    )
    scheduleTokenRefresh(backoff)
  }
}

function triggerImmediateRefresh(): void {
  if (!_authConfig) return
  if (_refreshTimer) clearTimeout(_refreshTimer)
  _refreshTimer = setTimeout(() => doRefreshAndSchedule(), UNAUTHORIZED_REFRESH_DEBOUNCE_MS)
}

export function parseJwtClaims(token: string): Record<string, string> | null {
  try {
    const parts = token.split(".")
    if (parts.length !== 3) return null
    const payload = Buffer.from(parts[1], "base64url").toString("utf-8")
    return JSON.parse(payload)
  } catch {
    return null
  }
}
