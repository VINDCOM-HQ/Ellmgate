import { onMount, createSignal, Show } from "solid-js"
import { exchangeCode, getStoredPkceParams, clearPkceParams, type TokenSet } from "@/utils/oidc"
import { storeTokens } from "@/utils/enterprise-tokens"
import { resolveOidcConfigForCallback, resolveLoginPlan } from "@/config/enterprise-auth-config"
import { AuthCard, AuthRetryButton, AuthShell, AuthStatusLine } from "@/components/auth-shell"
import { LoginNotice } from "@/components/login-notice"
import { applyForcedLoginDark } from "@/utils/webui-theme"
import { transportFailureOf } from "@/utils/transport-failure"

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

function sanitiseReturnUrl(raw: string | null | undefined, origin: string): string {
  if (!raw) return "/"
  if (/^[\/\\][\/\\]/.test(raw)) return "/"
  try {
    const url = new URL(raw, origin)
    if (url.origin !== origin) return "/"
    return url.pathname + url.search + url.hash
  } catch {
    return "/"
  }
}

export default function AuthCallback() {
  const [error, setError] = createSignal<string | null>(null)

  onMount(() => {
    applyForcedLoginDark()
    void (async () => {
      try {
        const params = new URLSearchParams(window.location.search)
        const code = params.get("code")
        const state = params.get("state")
        const errorParam = params.get("error")
        const errorDescription = params.get("error_description")

        if (errorParam) {
          setError(friendlyIdpError(errorParam, errorDescription))
          return
        }

        if (!code || !state) {
          setError("Missing authorization code or state. Please sign in again.")
          clearPkceParams()
          return
        }

        const pkce = getStoredPkceParams()
        if (!pkce.codeVerifier || !pkce.state) {
          setError("Sign-in session expired. Please sign in again.")
          clearPkceParams()
          return
        }
        if (!constantTimeEquals(state, pkce.state)) {
          setError("State mismatch — possible CSRF attack. Please sign in again.")
          clearPkceParams()
          return
        }

        const plan = await resolveLoginPlan()
        if (plan.mode !== "enterprise") {
          setError("Authentication is not configured for this deployment.")
          clearPkceParams()
          return
        }
        const oidcConfig = resolveOidcConfigForCallback()
        if (!oidcConfig) {
          setError("Unable to resolve OIDC configuration")
          return
        }
        const tokens: TokenSet = await exchangeCode(oidcConfig, code, pkce.codeVerifier)

        storeTokens(tokens)
        const returnUrl = sanitiseReturnUrl(pkce.returnUrl, window.location.origin)
        clearPkceParams()

        window.location.href = returnUrl
      } catch (err: unknown) {
        setError(friendlyCallbackError(err))
      }
    })()
  })

  return (
    <AuthShell>
      <Show when={error()} fallback={<AuthStatusLine>Completing authentication…</AuthStatusLine>}>
        {(msg) => (
          <AuthCard
            title="Authentication failed"
            body="We couldn't finish signing you in. Try again or contact your administrator."
          >
            <LoginNotice tone="error">{msg()}</LoginNotice>
            <AuthRetryButton
              onClick={() => {
                clearPkceParams()
                window.location.href = "/login"
              }}
            >
              Return to sign in
            </AuthRetryButton>
          </AuthCard>
        )}
      </Show>
    </AuthShell>
  )
}

const IDP_ERROR_MESSAGES: Record<string, string> = {
  access_denied: "Access denied. Please contact your administrator.",
  login_required: "Your session has expired. Please sign in again.",
  interaction_required: "Additional authentication is required. Please try again.",
  server_error: "A server error occurred. Please try again later.",
  temporarily_unavailable: "The authentication service is temporarily unavailable.",
  invalid_grant: "Your session has expired. Please sign in again.",
  consent_required: "Administrator consent is required for this application.",
}

function friendlyIdpError(code: string, _description: string | null): string {
  return IDP_ERROR_MESSAGES[code] ?? "Authentication failed. Please try again."
}

function friendlyCallbackError(error: unknown): string {
  switch (transportFailureOf(error)) {
    case "timeout":
      return "The sign-in request timed out. Please try again."
    case "network":
      return "Could not reach the authentication service. Check your network and try again."
    case null:
      return "Authentication failed. Please sign in again."
  }
}
