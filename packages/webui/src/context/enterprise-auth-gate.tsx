import { bearerFor } from "@vindcom/platform-core/auth/bearer"
import { createSignal, createResource, createMemo, createEffect, Show, type ParentProps } from "solid-js"
import { AuthCard, AuthRetryButton, AuthShell, AuthStatusLine } from "@/components/auth-shell"
import { LoginNotice } from "@/components/login-notice"
import { refreshTokens, type OidcConfig, type TokenSet } from "@/utils/oidc"
import { loadTokens, storeTokens, clearTokens, isExpired, storeEnrollmentConfig } from "@/utils/enterprise-tokens"
import {
  EnterpriseConfigContext,
  createEnterpriseConfigStore,
  type EnterpriseConfigState,
} from "@/context/enterprise-config"
import { resolveLoginPlan, toOidcConfig, type ResolvedEnterpriseConfig } from "@/config/enterprise-auth-config"
import { refreshCommunityTokens } from "@/utils/community-auth"
import type { AuthMode } from "@vindcom/platform-core/auth/auth-mode"
import { authDebug, getAuthDebugLog } from "@/utils/auth-debug"
import { errorNameOf } from "@/utils/client-log"
import { WebuiHeartbeat } from "@/components/webui-heartbeat"
import { applyForcedLoginDark } from "@/utils/webui-theme"
import {
  bootstrapClientEvent,
  bootstrapFailureOf,
  summariseBootstrapFailure,
  type BootstrapFailure,
} from "@/context/bootstrap-failure"
import { ClientEventsReporting } from "@/components/client-events-reporting"
import { recordClientEvent } from "@/utils/client-event-reporter"
import { enterpriseStateOf, fetchBootstrap } from "@/context/bootstrap-reply"

function callBootstrapApi(adminConsoleUrl: string, token: string) {
  authDebug.info("callBootstrapApi: page origin", { origin: window.location.origin })
  return fetchBootstrap(adminConsoleUrl, token)
}

async function resolveTokensAndBootstrap(
  config: ResolvedEnterpriseConfig,
): Promise<EnterpriseConfigState | "redirect"> {
  const oidcConfig: OidcConfig = toOidcConfig(config)

  authDebug.info("resolveTokensAndBootstrap: resolved config", {
    adminConsoleUrl: config.adminConsoleUrl,
    idpType: config.idpType,
    redirectUri: config.redirectUri,
    origin: window.location.origin,
  })

  let tokens = loadTokens()

  if (tokens && isExpired(tokens) && tokens.refreshToken) {
    authDebug.info("resolveTokensAndBootstrap: stored token expired, refreshing")
    try {
      tokens = await refreshTokens(oidcConfig, tokens.refreshToken)
      storeTokens(tokens)
      authDebug.info("resolveTokensAndBootstrap: token refresh succeeded")
    } catch (err) {
      authDebug.warn("resolveTokensAndBootstrap: token refresh failed", { errorName: errorNameOf(err) })
      tokens = null
    }
  } else if (tokens && isExpired(tokens)) {
    tokens = null
  }

  if (!tokens) {
    authDebug.info("resolveTokensAndBootstrap: no valid tokens, redirecting to /login")
    window.location.replace("/login")
    return "redirect"
  }

  authDebug.info("resolveTokensAndBootstrap: have valid tokens, calling bootstrap")

  const bearer = bearerFor(tokens)
  const data = await callBootstrapApi(config.adminConsoleUrl, bearer)

  storeEnrollmentConfig({
    tenantId: config.tenantId || data.tenant.idpDirectoryId,
    clientId: config.clientId,
    adminConsoleUrl: config.adminConsoleUrl,
    scopes: config.scopes.join(" "),
    discoveryUrl: config.discoveryUrl,
    idpType: config.idpType ?? "oidc",
    redirectUri: config.redirectUri !== `${window.location.origin}/auth/callback` ? config.redirectUri : undefined,
  })

  return enterpriseStateOf(config.adminConsoleUrl, tokens, data)
}

async function resolveCommunityTokensAndBootstrap(
  signal: AuthMode.Signal,
): Promise<EnterpriseConfigState | "redirect"> {
  const adminConsoleUrl = signal.issuer ?? ""

  let tokens = loadTokens()

  if (tokens && isExpired(tokens) && tokens.refreshToken) {
    try {
      tokens = await refreshCommunityTokens(signal, tokens.refreshToken)
      storeTokens(tokens)
    } catch (err) {
      authDebug.warn("resolveCommunityTokensAndBootstrap: token refresh failed", { errorName: errorNameOf(err) })
      tokens = null
    }
  } else if (tokens && isExpired(tokens)) {
    tokens = null
  }

  if (!tokens) {
    window.location.replace("/login")
    return "redirect"
  }

  const bearer = bearerFor(tokens)
  const data = await callBootstrapApi(adminConsoleUrl, bearer)

  return enterpriseStateOf(adminConsoleUrl, tokens, data)
}

export function EnterpriseAuthGate(props: ParentProps) {
  const [error, setError] = createSignal<BootstrapFailure | null>(null)

  const [configState] = createResource(async () => {
    try {
      const plan = await resolveLoginPlan()
      if (plan.mode === "not-configured") {
        window.location.replace("/login")
        return "redirect"
      }
      if (plan.mode === "community") {
        return await resolveCommunityTokensAndBootstrap(plan.signal)
      }
      return await resolveTokensAndBootstrap(plan.config)
    } catch (err: unknown) {
      const failure = bootstrapFailureOf(err)
      authDebug.error("EnterpriseAuthGate: bootstrap failed", { errorName: errorNameOf(err) })
      if (failure.unreachable) {
        authDebug.error(
          "EnterpriseAuthGate: the request never completed (no HTTP status). Likely CORS, TLS, or an unreachable host — " +
            "the browser blocks the response before JS can read it. Verify the Admin Console allows this origin " +
            "(ADDITIONAL_CORS_ORIGINS) and is reachable over HTTPS. See the Network tab for the blocked request.",
        )
      }
      recordClientEvent(bootstrapClientEvent(failure))
      setError(failure)
      return undefined
    }
  })

  const showApp = createMemo(() => {
    if (configState.loading) return false
    if (configState.state === "errored") return false
    const v = configState()
    return v !== undefined && v !== "redirect"
  })

  const summary = createMemo(() => summariseBootstrapFailure(error()))

  createEffect(() => {
    if (!showApp()) applyForcedLoginDark()
  })

  return (
    <Show
      when={showApp()}
      fallback={
        <AuthShell>
          <Show when={error()} fallback={<AuthStatusLine>Loading your workspace…</AuthStatusLine>}>
            <AuthCard title={summary().title} body={summary().description}>
              <LoginNotice tone="error">
                <strong>{summary().headline}</strong>
                <Show when={summary().status}>
                  <p class="m-0">HTTP {summary().status}</p>
                </Show>
              </LoginNotice>

              <Show when={summary().detail}>
                <pre data-slot="auth-detail">{summary().detail}</pre>
              </Show>

              <details data-slot="auth-diagnostics">
                <summary>Show diagnostics</summary>
                <pre data-slot="auth-detail">{getAuthDebugLog() || "No diagnostics captured."}</pre>
              </details>

              <AuthRetryButton
                onClick={() => {
                  clearTokens()
                  window.location.reload()
                }}
              >
                Retry sign-in
              </AuthRetryButton>

              <p data-slot="auth-hint">
                If this keeps happening, wait a minute before retrying or contact your administrator.
              </p>
            </AuthCard>
          </Show>
        </AuthShell>
      }
    >
      {(_) => {
        const state = configState() as EnterpriseConfigState
        const store = createEnterpriseConfigStore(state)

        return (
          <EnterpriseConfigContext.Provider value={store}>
            <ClientEventsReporting />
            <WebuiHeartbeat>{props.children}</WebuiHeartbeat>
          </EnterpriseConfigContext.Provider>
        )
      }}
    </Show>
  )
}
