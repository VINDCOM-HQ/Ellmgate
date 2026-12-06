<script lang="ts">
  import { BrowserSessionClient } from "#lib/browser-session-client.ts"
  import { imageFallback } from "#lib/image-fallback.ts"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import TronGrid from "#lib/components/TronGrid.svelte"
  import { LoginReturn } from "#lib/login-return.ts"
  import { ConsoleAccessRefusal } from "#lib/console-access-refusal.ts"
  import "#lib/styles/auth.css"

  function generateCodeVerifier(): string {
    const array = new Uint8Array(32)
    crypto.getRandomValues(array)
    return btoa(String.fromCharCode(...array))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "")
  }

  async function generateCodeChallenge(verifier: string): Promise<string> {
    const data = new TextEncoder().encode(verifier)
    const digest = await crypto.subtle.digest("SHA-256", data)
    return btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "")
  }

  async function handleLogin() {
    const ssoConfig = page.data.ssoConfig
    if (!ssoConfig) return
    const clientId = ssoConfig.clientId
    const authUrl = ssoConfig.authorizationEndpoint
    const scopes = ssoConfig.scopes
    const redirectUri = `${window.location.origin}/auth/callback`

    const returnUrl = LoginReturn.safePath(page.url.searchParams.get("returnUrl"), window.location.origin)
    if (returnUrl) {
      sessionStorage.setItem("oauth_return_url", returnUrl)
    }

    const state = crypto.randomUUID()
    sessionStorage.setItem("oauth_state", state)

    const codeVerifier = generateCodeVerifier()
    sessionStorage.setItem("oauth_code_verifier", codeVerifier)
    const codeChallenge = await generateCodeChallenge(codeVerifier)

    const nonce = generateCodeVerifier()
    sessionStorage.setItem("oauth_nonce", nonce)

    const params = new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      redirect_uri: redirectUri,
      scope: scopes,
      response_mode: "query",
      prompt: "select_account",
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
    })

    window.location.href = `${authUrl}?${params.toString()}`
  }

  const authMode = $derived(page.data.authMode ?? "oidc")
  let showBreakGlass = $state(false)
  let localEmail = $state("")
  let localPassword = $state("")
  let localSubmitting = $state(false)
  let localError = $state<string | null>(null)

  async function handleLocalLogin(e: Event) {
    e.preventDefault()
    localError = null
    localSubmitting = true
    try {
      const result = await BrowserSessionClient.signInWithPassword({ email: localEmail, password: localPassword })
      const ret = LoginReturn.safePath(page.url.searchParams.get("returnUrl"), window.location.origin)
      if (result.passwordChangeRequired) {
        const query = ret ? `?returnUrl=${encodeURIComponent(ret)}` : ""
        window.location.replace(`/login/change-password${query}`)
        return
      }
      window.location.replace(ret ?? "/")
    } catch (error) {
      if (ConsoleAccessRefusal.matches(error)) {
        window.location.replace(ConsoleAccessRefusal.PAGE)
        return
      }
      localError = BrowserSessionClient.failureMessage(error, BrowserSessionClient.SIGN_IN_FAILED)
    } finally {
      localSubmitting = false
    }
  }

  const idpType = $derived(page.data.ssoConfig?.idpType ?? "oidc")

  const PROVIDER_LABELS: Record<string, string> = {
    entra: "Microsoft Entra",
    google: "Google",
    okta: "Okta",
    auth0: "Auth0",
    keycloak: "Keycloak",
    oidc: "SSO",
  }
  const providerLabel = $derived(PROVIDER_LABELS[idpType] ?? "SSO")

  const branding = $derived(page.data.branding)

  const ERROR_MESSAGES: Record<string, string> = {
    access_denied: "Access denied. Please contact your administrator.",
    login_required: "Your session has expired. Please sign in again.",
    interaction_required: "Additional authentication is required. Please try again.",
    server_error: "A server error occurred. Please try again later.",
    temporarily_unavailable: "The authentication service is temporarily unavailable.",
    invalid_grant: "Your session has expired. Please sign in again.",
    consent_required: "Administrator consent is required for this application.",
    session_expired: "Your session has expired. Please sign in again.",
    invalid_state: "Authentication request was tampered with. Please try again.",
    missing_code: "No authorization code received. Please try again.",
    no_token: "Authentication succeeded but no token was returned.",
    token_exchange_failed: "Failed to complete authentication. Please try again.",
  }

  const rawError = $derived(page.url.searchParams.get("error"))
  const error = $derived(rawError ? (ERROR_MESSAGES[rawError] ?? "Authentication failed. Please try again.") : null)
  let logoError = $state(false)

  const REASON_MESSAGES: Record<string, { message: string; type: "info" | "success" }> = {
    unauthenticated: { message: "Your session has expired. Please sign in again.", type: "info" },
    logout: { message: "You have been signed out successfully.", type: "success" },
    password_changed: { message: "Your password has been changed. Sign in with your new password.", type: "success" },
    logout_other_tab: { message: "You were signed out from another tab.", type: "info" },
    "session timeout: idle": { message: "You were signed out due to inactivity.", type: "info" },
    "session timeout: absolute": { message: "Your session reached its maximum duration. Please sign in again.", type: "info" },
  }

  const reason = $derived(page.url.searchParams.get("reason"))
  const reasonBanner = $derived(reason ? (REASON_MESSAGES[reason] ?? null) : null)

  onMount(() => {
    const target = LoginReturn.redirectFor({
      authenticated: Boolean(page.data.authenticated),
      returnUrl: page.url.searchParams.get("returnUrl"),
      origin: window.location.origin,
    })
    if (target) {
      window.location.replace(target)
      return
    }

    if (reason || rawError) {
      const cleanUrl = new URL(window.location.href)
      cleanUrl.searchParams.delete("reason")
      cleanUrl.searchParams.delete("error")
      history.replaceState(null, "", cleanUrl.toString())
    }
  })
</script>

<svelte:head>
  <title>Sign In - {branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="login-page">
  <TronGrid />

  <div class="login-page-orb login-page-orb-1" aria-hidden="true"></div>
  <div class="login-page-orb login-page-orb-2" aria-hidden="true"></div>

  <div class="login-page-watermark" aria-hidden="true">
    {#if logoError}
      <div class="login-watermark-fallback">{(branding?.appShortName ?? "E").charAt(0)}</div>
    {:else}
      <img
        src="/assets/branding/logo-light.svg"
        alt=""
        class="login-watermark-logo"
        draggable={false}
        {@attach imageFallback(() => { logoError = true })}
      />
    {/if}
  </div>

  <main class="login-shell">
    <section class="login-intro" aria-labelledby="login-intro-heading">
      <div class="login-product-id">
        <div class="login-product-copy">
          <img
            src="/assets/branding/full-logo-light.svg"
            alt="Ellmgate"
            class="login-product-fulllogo"
            draggable={false}
          />
          <span class="login-product-subtitle">{branding?.appDescription ?? "Admin Console"}</span>
        </div>
      </div>

      <div class="login-intro-copy">
        <h1 id="login-intro-heading">Enterprise AI governance</h1>
        <p>Configure models, enforce policies, and review agent activity from one console.</p>
      </div>

      <p class="login-intro-footer">
        &copy; {new Date().getFullYear()} {branding?.appShortName || "Ellmgate"}
      </p>
    </section>

    <section class="login-form-column" aria-labelledby="login-form-heading">
      <div class="login-card">
        <div class="login-header">
          <h2 id="login-form-heading">Welcome back</h2>
          <p>Sign in to access the management console.</p>
        </div>

        {#if reasonBanner}
          <div class="login-reason" class:login-reason-success={reasonBanner.type === "success"}>
            <svg class="login-error-icon" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
              {#if reasonBanner.type === "success"}
                <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>
              {:else}
                <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
              {/if}
            </svg>
            <span>{reasonBanner.message}</span>
          </div>
        {/if}

        {#if error}
          <div class="login-error">
            <svg class="login-error-icon" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
            </svg>
            <span>{error}</span>
          </div>
        {/if}

        {#snippet localForm()}
          <form class="login-local-form" onsubmit={handleLocalLogin}>
            {#if localError}
              <div class="login-error"><span>{localError}</span></div>
            {/if}
            <label class="login-field">
              <span>Email</span>
              <input type="email" bind:value={localEmail} autocomplete="username" required />
            </label>
            <label class="login-field">
              <span>Password</span>
              <input type="password" bind:value={localPassword} autocomplete="current-password" required />
            </label>
            <button type="submit" class="login-button" disabled={localSubmitting}>
              {localSubmitting ? "Signing in…" : "Sign in"}
            </button>
          </form>
        {/snippet}

        {#if authMode === "local"}
          {@render localForm()}
          <p class="login-hint">Community edition.<br />Local administrator sign-in.</p>
        {:else}
        <button onclick={handleLogin} class="login-button">
          {#if idpType === "entra"}
            <svg class="login-ms-logo" viewBox="0 0 21 21" fill="none">
              <rect width="10" height="10" fill="#f25022"/>
              <rect x="11" width="10" height="10" fill="#7fba00"/>
              <rect y="11" width="10" height="10" fill="#00a4ef"/>
              <rect x="11" y="11" width="10" height="10" fill="#ffb900"/>
            </svg>
          {:else if idpType === "google"}
            <svg class="login-ms-logo" viewBox="0 0 48 48" fill="none">
              <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
              <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
              <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
              <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
            </svg>
          {:else}
            <svg class="login-ms-logo" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="3" y="11" width="18" height="10" rx="2"/><circle cx="12" cy="5" r="2"/><path d="M12 7v4"/>
            </svg>
          {/if}
          Sign in with {providerLabel}
        </button>

        <div class="login-divider">
          <span>Enterprise SSO</span>
        </div>

        <p class="login-hint">
          Your organisation uses {providerLabel} for authentication.
          Contact your administrator if you don't have access.
        </p>

        <button type="button" class="login-breakglass" onclick={() => (showBreakGlass = !showBreakGlass)}>
          {showBreakGlass ? "Hide owner sign-in" : "Owner sign-in (break-glass)"}
        </button>
        {#if showBreakGlass}
          {@render localForm()}
          <p class="login-hint">Only the owner account can sign in locally while an identity provider is configured.</p>
        {/if}
        {/if}
      </div>

      <p class="login-footer">
        {#if authMode === "local"}
          Secured by local sign-in
        {:else}
          Secured by {providerLabel}
        {/if}
      </p>
    </section>
  </main>
</div>

<style>
  .login-page {
    position: relative;
    isolation: isolate;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 100vh;
    min-height: 100dvh;
    background: var(--ellmgate-sidebar, #080c14);
  }

  .login-breakglass {
    margin-top: 1rem;
    background: none;
    border: none;
    color: color-mix(in srgb, var(--ellmgate-primary, #3fbf8f) 80%, white);
    font-size: 0.8125rem;
    cursor: pointer;
    text-decoration: underline;
    text-underline-offset: 2px;
    opacity: 0.75;
  }
  .login-breakglass:hover {
    opacity: 1;
  }

  .login-page-orb {
    position: absolute;
    border-radius: 50%;
    filter: blur(80px);
    pointer-events: none;
    z-index: 0;
  }
  .login-page-orb-1 {
    width: 500px;
    height: 500px;
    top: -120px;
    right: -100px;
    background: color-mix(in srgb, var(--ellmgate-primary, #3fbf8f) 12%, transparent);
  }
  .login-page-orb-2 {
    width: 400px;
    height: 400px;
    bottom: -80px;
    left: -60px;
    background: color-mix(in srgb, var(--ellmgate-accent, #21b6c7) 10%, transparent);
  }

  .login-page-watermark {
    position: absolute;
    inset: 0;
    z-index: 1;
    pointer-events: none;
    overflow: hidden;
  }

  .login-watermark-logo {
    position: absolute;
    right: 0;
    bottom: 0;
    width: min(52vw, 26rem);
    max-width: none;
    height: auto;
    opacity: 0.12;
    user-select: none;
    transform: translate(12%, 14%);
    transform-origin: 100% 100%;
  }

  .login-watermark-fallback {
    position: absolute;
    right: 2rem;
    bottom: 2rem;
    width: 5rem;
    height: 5rem;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 1.25rem;
    background: color-mix(in srgb, var(--ellmgate-primary, #3fbf8f) 12%, transparent);
    color: var(--ellmgate-primary, #3fbf8f);
    font-size: 2rem;
    font-weight: 700;
    opacity: 0.35;
  }

  .login-shell {
    position: relative;
    z-index: 2;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 2.5rem;
    width: 100%;
    max-width: 1080px;
    padding: clamp(1.5rem, 4vw, 3.5rem);
  }

  @media (min-width: 1024px) {
    .login-shell {
      flex-direction: row;
      align-items: center;
      gap: clamp(2.5rem, 6vw, 5rem);
    }
  }

  .login-intro {
    display: flex;
    flex-direction: column;
    gap: 1.5rem;
    flex: 1;
    min-width: 0;
  }

  @media (min-width: 1024px) {
    .login-intro {
      max-width: 520px;
    }
  }

  .login-product-id {
    display: flex;
    align-items: center;
    gap: 0.875rem;
    cursor: default;
    user-select: none;
  }

  .login-product-copy {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
  }

  .login-product-subtitle {
    font-size: 0.8125rem;
    font-weight: 400;
    line-height: 1.4;
    color: #64748b;
  }

  .login-intro-copy h1 {
    margin: 0;
    font-size: clamp(1.625rem, 3vw, 1.875rem);
    font-weight: 700;
    color: white;
    line-height: 1.2;
    letter-spacing: -0.025em;
  }

  .login-intro-copy p {
    margin: 0.75rem 0 0;
    font-size: 1rem;
    color: #94a3b8;
    line-height: 1.55;
    max-width: 420px;
  }




  .login-intro-footer {
    margin: 0.5rem 0 0;
    font-size: 0.75rem;
    color: #475569;
  }

  @media (max-width: 1023px) {
    .login-intro-footer {
      display: none;
    }
  }

  .login-form-column {
    width: 100%;
    max-width: 380px;
    flex-shrink: 0;
  }

  @media (min-width: 1024px) {
    .login-form-column {
      margin-left: auto;
    }
  }

  @media (max-width: 1023px) {
    .login-form-column {
      max-width: none;
    }
  }

  .login-card {
    background: var(--ellmgate-surface, white);
    border: 1px solid var(--ellmgate-border, #e2e8f0);
    border-radius: 16px;
    padding: 2.5rem;
    box-shadow:
      0 1px 3px rgba(0, 0, 0, 0.04),
      0 8px 24px rgba(0, 0, 0, 0.06);
  }

  :global(.dark) .login-card {
    background: color-mix(in srgb, var(--ellmgate-surface, #111827) 88%, transparent);
    border-color: color-mix(in srgb, var(--ellmgate-border, #1e3a32) 50%, transparent);
    box-shadow:
      0 1px 3px rgba(0, 0, 0, 0.2),
      0 8px 24px rgba(0, 0, 0, 0.3);
  }

  .login-header {
    margin-bottom: 2rem;
  }

  .login-header h2 {
    font-size: 1.25rem;
    font-weight: 700;
    color: var(--ellmgate-text, #0f172a);
  }

  .login-header p {
    margin-top: 0.375rem;
    font-size: 0.875rem;
    color: var(--ellmgate-text-secondary, #64748b);
  }

  :global(.dark) .login-header h2 {
    color: var(--ellmgate-text, white);
  }

  :global(.dark) .login-header p {
    color: var(--ellmgate-text-secondary, #94a3b8);
  }

  .login-error {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.75rem 1rem;
    margin-bottom: 1.25rem;
    border-radius: 10px;
    background: color-mix(in srgb, var(--ellmgate-error, #ef4444) 8%, white);
    border: 1px solid color-mix(in srgb, var(--ellmgate-error, #ef4444) 25%, white);
    color: var(--ellmgate-error, #dc2626);
    font-size: 0.8125rem;
  }

  .login-error-icon {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
  }

  :global(.dark) .login-error {
    background: color-mix(in srgb, var(--ellmgate-error, #dc2626) 10%, transparent);
    border-color: color-mix(in srgb, var(--ellmgate-error, #dc2626) 30%, transparent);
    color: var(--ellmgate-error, #f87171);
  }

  .login-reason {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.75rem 1rem;
    margin-bottom: 1.25rem;
    border-radius: 10px;
    background: color-mix(in srgb, #60a5fa 8%, white);
    border: 1px solid color-mix(in srgb, #93c5fd 25%, white);
    color: #1d4ed8;
    font-size: 0.8125rem;
  }

  .login-reason-success {
    background: color-mix(in srgb, #22c55e 8%, white);
    border-color: color-mix(in srgb, #22c55e 25%, white);
    color: #15803d;
  }

  :global(.dark) .login-reason {
    background: color-mix(in srgb, #60a5fa 10%, transparent);
    border-color: color-mix(in srgb, #93c5fd 30%, transparent);
    color: #93c5fd;
  }

  :global(.dark) .login-reason-success {
    background: color-mix(in srgb, #22c55e 10%, transparent);
    border-color: color-mix(in srgb, #22c55e 30%, transparent);
    color: #86efac;
  }

  .login-field {
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
    font-size: 0.8125rem;
    color: var(--ellmgate-text-secondary, #9bb0c7);
  }

  .login-field input {
    padding: 0.625rem 0.875rem;
    border-radius: 8px;
    border: 1px solid rgba(255, 255, 255, 0.22);
    background: var(--ellmgate-surface, #172033);
    color: var(--ellmgate-text, #eef3f7);
    font-size: 0.875rem;
    transition: border-color 0.15s;
  }

  .login-field input:hover {
    border-color: rgba(255, 255, 255, 0.32);
  }

  .login-field input:focus {
    outline: none;
    border-color: var(--ellmgate-primary, #3fbf8f);
  }

  .login-button {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.75rem;
    width: 100%;
    padding: 0.75rem 1.25rem;
    border-radius: 10px;
    border: none;
    background: var(--ellmgate-primary, #3fbf8f);
    color: var(--primary-foreground, var(--ellmgate-primary-foreground, #07111f));
    font-size: 0.875rem;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.15s;
    box-shadow: 0 1px 2px color-mix(in srgb, var(--ellmgate-primary, #3fbf8f) 20%, transparent);
  }

  .login-button:hover {
    filter: brightness(1.1);
    box-shadow: 0 2px 8px color-mix(in srgb, var(--ellmgate-primary, #3fbf8f) 30%, transparent);
    transform: translateY(-1px);
  }

  .login-button:active {
    filter: brightness(0.9);
    transform: translateY(0);
    box-shadow: 0 1px 2px color-mix(in srgb, var(--ellmgate-primary, #3fbf8f) 20%, transparent);
  }

  .login-ms-logo {
    width: 18px;
    height: 18px;
  }

  .login-divider {
    display: flex;
    align-items: center;
    gap: 1rem;
    margin: 1.5rem 0;
  }

  .login-divider::before,
  .login-divider::after {
    content: "";
    flex: 1;
    height: 1px;
    background: var(--ellmgate-border, #e2e8f0);
  }

  .login-divider span {
    font-size: 0.6875rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: #94a3b8;
  }

  :global(.dark) .login-divider::before,
  :global(.dark) .login-divider::after {
    background: color-mix(in srgb, var(--ellmgate-border, #334155) 50%, transparent);
  }

  .login-hint {
    margin-top: 1.25rem;
    font-size: 0.8125rem;
    color: var(--ellmgate-text-secondary, #64748b);
    line-height: 1.45;
    text-align: center;
    text-wrap: balance;
    max-width: 100%;
  }

  :global(.dark) .login-hint {
    color: var(--ellmgate-text-secondary, #94a3b8);
  }

  .login-footer {
    margin-top: 1.5rem;
    text-align: center;
    font-size: 0.6875rem;
    color: #64748b;
  }
</style>
