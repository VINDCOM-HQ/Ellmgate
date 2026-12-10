import { createEffect, createSignal, Show, type JSX, onCleanup, onMount } from "solid-js"
import { fetch as tauriFetch } from "@tauri-apps/plugin-http"
import {
  HEARTBEAT_UNAUTHORIZED_EVENT,
  LicenseStatusDetail,
  PROVISIONING_CHANGED_EVENT,
  SESSION_EXPIRED_EVENT,
  announceSessionRestored,
  sessionExpiryCode,
} from "@ellmgate-ai/desktop-ui"
import { holdErrorToasts, showToast } from "@ellmgate-ai/ui/feedback/toast"
import { Reauthentication } from "@vindcom/platform-core/auth/reauthentication"
import { EngineProvision } from "@vindcom/platform-core/enrollment/engine-provision"
import { commands, events, type IdentityProvider, type SignInState } from "./bindings"
import { applyManagedDebugLogLevel, debugLog, flushDebugLog, type DebugLogLevel } from "./enterprise-auth-debug"
import { refreshManagedLogLevel } from "./managed-log-level"
import { t } from "./l10n"
import {
  desktopClientHeader,
  engineAuthorization,
  provisionFailureKey,
  sessionEndOutcomeCode,
  signInFailureCode,
  signInFailureMessage,
  signInPrompt,
} from "./enterprise-provision"
import { endCurrentSession } from "./enterprise-session"
import { auditEvent, loginFailureEvent, recordSignedInUser } from "./enterprise-audit"
import { EnterpriseSignInScreen } from "./enterprise-sign-in-screen"
import { engineStartFailure, invokeChecked } from "./ipc-error"
import { identityOf, type AuthIdentity } from "./auth-identity"
import { ReauthDialog } from "./reauth-dialog"
import { BlockedOverlay } from "./blocked-overlay"
import { setAuthLocked } from "./auth-lock"

const CACHED_CONFIG_NOTICE_MS = 15_000

type AuthState = "checking" | "authenticating" | "password" | "syncing" | "ready" | "enrol" | "error"

const session: {
  freshSignInRequired: boolean
  lastSignInWasFresh: boolean
  provider: IdentityProvider | null
  passwordSignIn: boolean
} = {
  freshSignInRequired: false,
  lastSignInWasFresh: false,
  provider: null,
  passwordSignIn: false,
}

export function resumeEngineSignIn(): void {
  void commands.resumeSignIn().catch((thrown: unknown) => {
    debugLog.debug("resumeEngineSignIn: not resumed:", signInFailureCode(thrown))
  })
}

async function engineEndpoint(): Promise<{ url: string; password: string | null }> {
  const ready = await invokeChecked(() => commands.awaitInitialization())
  return { url: ready.url.replace(/\/$/, ""), password: ready.password }
}

export function EnterpriseAuthGate(props: Readonly<{ children: JSX.Element }>) {
  const [authError, setAuthError] = createSignal<string | null>(null)
  const cachedLogoUrl = () => null
  const [authState, setAuthState] = createSignal<AuthState>("checking")
  const [identity, setIdentity] = createSignal<AuthIdentity | null>(null)
  const [reauthRequired, setReauthRequired] = createSignal(false)
  const [reauthInProgress, setReauthInProgress] = createSignal(false)
  const [reauthError, setReauthError] = createSignal<string | null>(null)
  const [licenseBlocked, setLicenseBlocked] = createSignal(true)
  const [licenseBlockedReason, setLicenseBlockedReason] = createSignal<string | null>(
    "Not activated. This deployment requires an active community or enterprise licence in the admin console.",
  )
  const [licenseBlockedUntil, setLicenseBlockedUntil] = createSignal<string | null>(null)
  const toastHold: { release: (() => void) | null } = { release: null }

  const quietToasts = () => {
    toastHold.release ??= holdErrorToasts()
  }

  const resumeToasts = () => {
    toastHold.release?.()
    toastHold.release = null
  }

  const requireReauthentication = (code: Reauthentication.Code) => {
    const outcome = Reauthentication.outcome(code, session.lastSignInWasFresh)
    session.lastSignInWasFresh = false
    if (outcome === "sign_in_not_accepted") {
      session.freshSignInRequired = false
      setReauthRequired(false)
      resumeToasts()
      setAuthError(Reauthentication.SIGN_IN_NOT_ACCEPTED_MESSAGE)
      setAuthState("error")
      return
    }
    session.freshSignInRequired = true
    if (!reauthRequired()) setReauthError(null)
    quietToasts()
    setReauthRequired(true)
  }

  const finishReauthentication = (state: SignInState) => {
    session.lastSignInWasFresh = session.freshSignInRequired
    session.freshSignInRequired = false
    setReauthRequired(false)
    setReauthError(null)
    setIdentity(identityOf(state) ?? identity())
    recordSignedInUser(state)
    resumeToasts()
    announceSessionRestored()
    showToast({ tone: "success", title: t("desktop.reauth.restored") })
  }

  const handleLicenseStatus = (event: Event) => {
    const parsed = LicenseStatusDetail.safeParse((event as CustomEvent).detail)
    if (!parsed.success) return
    setLicenseBlocked(parsed.data.blocked)
    setLicenseBlockedReason(parsed.data.reason)
    setLicenseBlockedUntil(parsed.data.until)
  }

  const handleHeartbeatUnauthorized = () => {
    auditEvent({ action: "token_rejected" }).catch(() => {})
    void commands.refreshSignIn().catch(() => undefined)
  }

  async function performSignOut(): Promise<void> {
    await auditEvent({ action: "logout" }).catch(() => {})
    await commands.signOut("signed_out").catch(() => undefined)
    await flushDebugLog()
    globalThis.location.reload()
  }

  const handleSignOut = () => {
    void performSignOut()
  }

  const handleSessionExpired = (event: Event) => {
    if (reauthRequired()) return
    void commands.signOut(null).catch(() => undefined)
    requireReauthentication(sessionExpiryCode(event))
  }

  const handleProvisioningChanged = () => {
    if (authState() !== "ready") return
    void refreshEngineLogLevel()
  }

  const stopSignInEnded = events.signInEnded.listen((event) => {
    auditEvent({ action: "token_refresh_failed", code: event.payload.code }).catch(() => {})
    requireReauthentication(sessionEndOutcomeCode(event.payload.code))
  })

  onMount(() => {
    globalThis.addEventListener(SESSION_EXPIRED_EVENT, handleSessionExpired)
    globalThis.addEventListener("ellmgate:license-status", handleLicenseStatus)
    globalThis.addEventListener(HEARTBEAT_UNAUTHORIZED_EVENT, handleHeartbeatUnauthorized)
    globalThis.addEventListener("ellmgate:sign-out", handleSignOut)
    globalThis.addEventListener(PROVISIONING_CHANGED_EVENT, handleProvisioningChanged)
  })

  onCleanup(() => {
    resumeToasts()
    void stopSignInEnded.then((stop) => stop())
    globalThis.removeEventListener(SESSION_EXPIRED_EVENT, handleSessionExpired)
    globalThis.removeEventListener("ellmgate:license-status", handleLicenseStatus)
    globalThis.removeEventListener(HEARTBEAT_UNAUTHORIZED_EVENT, handleHeartbeatUnauthorized)
    globalThis.removeEventListener("ellmgate:sign-out", handleSignOut)
    globalThis.removeEventListener(PROVISIONING_CHANGED_EVENT, handleProvisioningChanged)
  })

  function showFailure(thrown: unknown): void {
    if (engineStartFailure(thrown)) {
      setAuthError(thrown.message)
      setAuthState("error")
      return
    }
    const code = signInFailureCode(thrown)
    setAuthError(signInFailureMessage(code))
    setAuthState(code === "enrollment_revoked" || code === "no_console" ? "enrol" : "error")
  }

  async function engineTarget() {
    const endpoint = await engineEndpoint()
    return {
      baseUrl: endpoint.url,
      clientHeader: desktopClientHeader(__APP_VERSION__),
      headers: engineAuthorization(endpoint.password),
    }
  }

  function applyDesktopLogLevel(level: DebugLogLevel | undefined, debugUntil: string | undefined): void {
    applyManagedDebugLogLevel(level, debugUntil)
    commands.refreshManagedLogLevel().catch(() => {
      debugLog.warn("managed log level could not reach the desktop backend")
    })
  }

  async function refreshEngineLogLevel(): Promise<void> {
    try {
      const read = await refreshManagedLogLevel(tauriFetch, await engineTarget(), applyDesktopLogLevel)
      if (read.kind === "unavailable") debugLog.warn("managed log level unavailable; the last level stays")
    } catch {
      debugLog.warn("managed log level unavailable; the engine endpoint could not be read")
    }
  }

  async function provisionOrBlock(): Promise<boolean> {
    const engine = await engineTarget()
    const answer = await EngineProvision.request(tauriFetch, engine)
    const verdict = EngineProvision.verdict(answer)
    if (verdict.kind === "blocked") {
      debugLog.error("syncAndStartServices: engine provisioning blocked:", verdict.reason)
      if (verdict.reason === "revoked") await endCurrentSession()
      setAuthError(t(provisionFailureKey(verdict.reason, answer)))
      setAuthState(verdict.reason === "revoked" ? "enrol" : "error")
      await flushDebugLog()
      return false
    }
    const managedLevel = await refreshManagedLogLevel(tauriFetch, engine, applyDesktopLogLevel)
    if (managedLevel.kind === "unavailable") debugLog.warn("managed log level unavailable; the last level stays")
    if (verdict.cached) {
      showToast({
        tone: "warning",
        title: t("desktop.provision.warning.cachedTitle"),
        description: t("desktop.provision.warning.cached"),
        duration: CACHED_CONFIG_NOTICE_MS,
      })
    }
    return true
  }

  async function syncAndStartServices(state: SignInState): Promise<void> {
    setAuthState("syncing")
    if (!(await provisionOrBlock())) return
    recordSignedInUser(state)
    await flushDebugLog()
    setAuthState("ready")
  }

  const [authenticated, setAuthenticated] = createSignal(false)
  const appRunning = () => authState() === "ready" && authenticated()

  createEffect(() => setAuthLocked(appRunning() && (licenseBlocked() || reauthRequired())))
  onCleanup(() => setAuthLocked(false))

  async function signInFailed(thrown: unknown): Promise<void> {
    showFailure(thrown)
    await flushDebugLog()
    const code = engineStartFailure(thrown) ? "engine_unavailable" : signInFailureCode(thrown)
    await auditEvent(loginFailureEvent(code)).catch(() => {})
  }

  async function completeSignIn(state: SignInState): Promise<void> {
    session.lastSignInWasFresh = false
    setIdentity(identityOf(state))
    await auditEvent({ action: "login_success", kind: "interactive", provider: session.provider }).catch(() => {})
    await syncAndStartServices(state)
    setAuthenticated(authState() === "ready")
  }

  async function startSignIn(): Promise<void> {
    setAuthState("checking")
    await commands.cancelSignIn().catch(() => undefined)
    try {
      await engineEndpoint()
      const resolved = await commands.signInMethod()
      session.provider = resolved.provider
      session.passwordSignIn = resolved.provider === null
      if (session.passwordSignIn) {
        setAuthState("password")
        return
      }
      setAuthState("authenticating")
      await completeSignIn(await commands.signIn(signInPrompt(false)))
    } catch (thrown) {
      await signInFailed(thrown)
    }
  }

  onMount(() => {
    void startSignIn()
  })

  async function handlePasswordSignIn(state: SignInState): Promise<void> {
    try {
      await completeSignIn(state)
    } catch (thrown) {
      await signInFailed(thrown)
    }
  }

  async function handlePasswordReauth(state: SignInState): Promise<void> {
    finishReauthentication(state)
    await auditEvent({ action: "login_success", kind: "reauthentication", provider: null }).catch(() => {})
  }

  async function handleReauth(): Promise<void> {
    setReauthInProgress(true)
    setReauthError(null)
    try {
      const state = await commands.signIn(signInPrompt(session.freshSignInRequired))
      finishReauthentication(state)
      await auditEvent({ action: "login_success", kind: "reauthentication", provider: session.provider }).catch(
        () => {},
      )
    } catch (thrown) {
      const code = signInFailureCode(thrown)
      setReauthError(signInFailureMessage(code))
      await auditEvent(loginFailureEvent(code)).catch(() => {})
    } finally {
      setReauthInProgress(false)
    }
  }

  return (
    <Show
      when={authState() === "ready" && authenticated()}
      fallback={
        <EnterpriseSignInScreen
          cachedLogoUrl={cachedLogoUrl}
          authState={authState}
          authError={authError}
          onPasswordSignIn={handlePasswordSignIn}
        />
      }
    >
      <Show when={licenseBlocked() && !reauthRequired()}>
        <BlockedOverlay reason={licenseBlockedReason} until={licenseBlockedUntil} onSignOut={handleSignOut} />
      </Show>
      <Show when={reauthRequired()}>
        <ReauthDialog
          identity={identity}
          passwordSignIn={session.passwordSignIn}
          busy={reauthInProgress}
          error={reauthError}
          onBrowserSignIn={() => void handleReauth()}
          onPasswordSignedIn={handlePasswordReauth}
          onSignOut={handleSignOut}
        />
      </Show>
      {props.children}
    </Show>
  )
}
