import { Match, Show, Switch, createSignal, onCleanup, onMount } from "solid-js"
import { buildAuthUrl } from "@/utils/oidc"
import { useNavigate } from "@solidjs/router"
import { loadTokens, isExpired, storeTokens } from "@/utils/enterprise-tokens"
import { CommunitySignIn } from "@/utils/community-sign-in"
import { CommunitySignInForm } from "@/components/community-sign-in-form"
import type { TokenSet } from "@/utils/oidc"
import {
  resolveLoginPlan,
  toOidcConfig,
  providerLabelForIdpType,
  type LoginPlan,
} from "@/config/enterprise-auth-config"
import { Spinner } from "@ellmgate-ai/ui/feedback/spinner"
import { SolarLockKeyhole, SolarShieldCheck } from "@/components/solar-linear-icons"
import { AuthCard, AuthShell } from "@/components/auth-shell"
import { LoginNotice } from "@/components/login-notice"
import { applyForcedLoginDark } from "@/utils/webui-theme"
import "@/styles/ethnocentric.css"
import { WebuiSettings } from "@/config/runtime-settings"

const APP_TITLE = WebuiSettings.read("VITE_ELLMGATE_WEBUI_APP_NAME")?.trim() || "Ellmgate WebUI"
const APP_PRODUCT = WebuiSettings.read("VITE_ELLMGATE_WEBUI_APP_PRODUCT_NAME")?.trim() || "Ellmgate"
const APP_TAGLINE = WebuiSettings.read("VITE_ELLMGATE_WEBUI_APP_TAGLINE")?.trim() || "WebUI"
const HAS_CUSTOM_PRODUCT_BRANDING = Boolean(WebuiSettings.read("VITE_ELLMGATE_WEBUI_APP_PRODUCT_NAME")?.trim())

const REASON_MESSAGES: Record<string, { message: string; type: "info" | "success" }> = {
  logout: { message: "You have been signed out.", type: "success" },
  unauthenticated: { message: "Your session has expired. Please sign in again.", type: "info" },
}

const ERROR_MESSAGES: Record<string, string> = {
  access_denied: "Access denied. Please contact your administrator.",
  login_required: "Your session has expired. Please sign in again.",
  interaction_required: "Additional authentication is required. Please try again.",
  server_error: "A server error occurred. Please try again later.",
  temporarily_unavailable: "The authentication service is temporarily unavailable.",
  invalid_grant: "Your session has expired. Please sign in again.",
  consent_required: "Administrator consent is required for this application.",
  invalid_state: "Authentication request was tampered with. Please try again.",
}

function ProviderButtonIcon(props: { idpType: string | undefined }) {
  const kind = () => (props.idpType ?? "oidc").toLowerCase()
  return (
    <Switch fallback={<SolarShieldCheck size={18} />}>
      <Match when={kind() === "entra"}>
        <svg class="size-[18px] shrink-0" viewBox="0 0 21 21" fill="none" aria-hidden="true">
          <rect width="10" height="10" fill="#f25022" />
          <rect x="11" width="10" height="10" fill="#7fba00" />
          <rect y="11" width="10" height="10" fill="#00a4ef" />
          <rect x="11" y="11" width="10" height="10" fill="#ffb900" />
        </svg>
      </Match>
      <Match when={kind() === "google"}>
        <svg class="size-[18px] shrink-0" viewBox="0 0 48 48" fill="none" aria-hidden="true">
          <path
            fill="#EA4335"
            d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
          />
          <path
            fill="#4285F4"
            d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
          />
          <path
            fill="#FBBC05"
            d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
          />
          <path
            fill="#34A853"
            d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
          />
        </svg>
      </Match>
      <Match when={kind() === "okta"}>
        <svg class="size-[18px] shrink-0" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="9" fill="#007DC1" />
          <circle cx="12" cy="12" r="3.5" fill="#FFFFFF" />
        </svg>
      </Match>
      <Match when={kind() === "auth0"}>
        <svg class="size-[18px] shrink-0" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            fill="#EB5424"
            d="M20.72 8.01 18.54 1.3h-5.06L11.3 8.01l-1.18 3.62 1.18 3.63 1.18 3.63-5.74-4.17-2.18-1.59-3.26-9.41 3.26-2.38h7.51zM3.28 8.01l2.18 6.7-2.18 1.59L1.1 14.72l2.18-6.71zm10.2 10.25 5.74-4.17-2.18-6.71-2.18 1.59 1.18 3.63-5.74 4.17 3.18 1.49z"
          />
        </svg>
      </Match>
      <Match when={kind() === "keycloak"}>
        <svg class="size-[18px] shrink-0" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            fill="#4D4D4D"
            d="M21 3H3L1.5 12 3 21h18l1.5-9L21 3z"
            fill-opacity="0.12"
            stroke="currentColor"
            stroke-width="1.4"
            stroke-linejoin="round"
          />
          <path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M8 9l4 3-4 3M13 12h3" />
        </svg>
      </Match>
    </Switch>
  )
}

export default function LoginPage() {
  const [ctaError, setCtaError] = createSignal<string | null>(null)
  const [continuing, setContinuing] = createSignal(false)

  const [plan, setPlan] = createSignal<LoginPlan | null>(null)
  const navigate = useNavigate()
  const communitySignal = () => {
    const p = plan()
    return p?.mode === "community" ? p.signal : null
  }
  const enterpriseConfig = () => {
    const p = plan()
    return p?.mode === "enterprise" ? p.config : null
  }
  const isCommunity = () => plan()?.mode === "community"
  const isConfigured = () => {
    const m = plan()?.mode
    return m === "community" || m === "enterprise"
  }
  const providerLabel = () => (isCommunity() ? "your account" : providerLabelForIdpType(enterpriseConfig()?.idpType))
  const idpType = () => enterpriseConfig()?.idpType

  const params = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "")
  const reason = params.get("reason") ?? ""
  const rawError = params.get("error")
  const idpErrorDescription = params.get("error_description")

  const reasonBanner = () => (reason && REASON_MESSAGES[reason] ? REASON_MESSAGES[reason] : null)
  const friendlyError = () =>
    rawError ? (ERROR_MESSAGES[rawError] ?? "Authentication failed. Please try again.") : null

  function signedIn(tokens: TokenSet): void {
    storeTokens(tokens)
    navigate(CommunitySignIn.returnPath(params.get("returnUrl"), window.location.origin), { replace: true })
  }

  onMount(() => {
    applyForcedLoginDark()
    document.title = `Sign in · ${APP_TITLE}`
    onCleanup(() => {
      document.title = APP_TITLE
    })

    const tokens = loadTokens()
    if (tokens && !isExpired(tokens)) {
      window.location.replace("/")
      return
    }
    void resolveLoginPlan().then(setPlan)
  })

  async function continueWithIdp() {
    const p = plan()
    if (!p || p.mode !== "enterprise") return
    setCtaError(null)
    setContinuing(true)
    try {
      const returnUrl = `${window.location.origin}/`
      const { url } = await buildAuthUrl(toOidcConfig(p.config), { returnUrl })
      window.location.href = url
    } catch (err: unknown) {
      setCtaError(err instanceof Error ? err.message : String(err))
      setContinuing(false)
    }
  }

  return (
    <AuthShell
      logo={
        HAS_CUSTOM_PRODUCT_BRANDING ? (
          <>
            <img src="/assets/branding/logo-mark-collapsed.svg" alt="" draggable={false} />
            <span class="brand-wordmark text-xl text-foreground">{APP_PRODUCT}</span>
          </>
        ) : undefined
      }
    >
      <AuthCard
        title={`Sign in to ${APP_PRODUCT}`}
        body={
          isCommunity()
            ? `Use your ${APP_PRODUCT} account to continue to ${APP_TAGLINE}.`
            : `Use your organisation account to continue to ${APP_TAGLINE}.`
        }
      >
        <Show when={reasonBanner()}>{(b) => <LoginNotice tone={b().type}>{b().message}</LoginNotice>}</Show>

        <Show when={friendlyError()}>{(msg) => <LoginNotice tone="error">{msg()}</LoginNotice>}</Show>

        <Show when={rawError && !friendlyError()}>
          <LoginNotice tone="error">
            <strong>{rawError}</strong>
            <Show when={idpErrorDescription}>
              <p class="m-0">{idpErrorDescription}</p>
            </Show>
          </LoginNotice>
        </Show>

        <Show when={plan() && !isConfigured()}>
          <p data-slot="auth-hint">
            Authentication is not configured for this deployment. Contact your administrator, or{" "}
            <a href="/">return to the app</a>.
          </p>
        </Show>

        <Show when={communitySignal()}>
          {(signal) => <CommunitySignInForm signal={signal()} onSignedIn={signedIn} />}
        </Show>

        <Show when={enterpriseConfig()}>
          <button
            type="button"
            data-component="auth-button"
            data-look="primary"
            disabled={continuing()}
            aria-busy={continuing() ? "true" : undefined}
            onClick={() => void continueWithIdp()}
          >
            <Show when={!continuing()} fallback={<Spinner />}>
              <ProviderButtonIcon idpType={idpType()} />
            </Show>
            <span>{continuing() ? "Redirecting…" : `Sign in with ${providerLabel()}`}</span>
          </button>

          <p data-slot="auth-hint">
            Your organisation uses <strong>{providerLabel()}</strong> for authentication. Contact your administrator if
            you don&apos;t have access.
          </p>

          <Show when={ctaError()}>{(message) => <LoginNotice tone="error">{message()}</LoginNotice>}</Show>
        </Show>
      </AuthCard>

      <Show when={isConfigured()}>
        <p data-slot="auth-secured">
          <SolarLockKeyhole size={12} />
          <span>Secured by {isCommunity() ? APP_PRODUCT : providerLabel()}</span>
        </p>
      </Show>
    </AuthShell>
  )
}
