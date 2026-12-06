<script lang="ts">
  import { BrowserSessionClient } from "#lib/browser-session-client.ts"
  import { imageFallback } from "#lib/image-fallback.ts"
  import { page } from "$app/state"
  import TronGrid from "#lib/components/TronGrid.svelte"
  import { logout } from "#lib/console-logout.ts"
  import "#lib/styles/auth.css"

  const MIN_PASSWORD_LENGTH = 12

  let newPassword = $state("")
  let confirm = $state("")
  let submitting = $state(false)
  let error = $state<string | null>(null)
  let logoError = $state(false)

  const branding = $derived(page.data.branding)
  const email = $derived(page.data.email ?? "")
  const resetNotice = $derived(page.data.resetNotice ?? null)

  function formatResetTime(iso: string): string {
    return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
  }
  const tooShort = $derived(newPassword.length > 0 && newPassword.length < MIN_PASSWORD_LENGTH)
  const mismatch = $derived(confirm.length > 0 && newPassword !== confirm)
  const canSubmit = $derived(newPassword.length >= MIN_PASSWORD_LENGTH && newPassword === confirm && !submitting)

  function signInAgainPath(): string {
    const returnUrl = page.data.returnUrl
    const query = new URLSearchParams({ reason: "password_changed" })
    if (returnUrl) query.set("returnUrl", returnUrl)
    return `/login?${query.toString()}`
  }

  async function handleSubmit(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    error = null
    if (!canSubmit) return
    submitting = true
    try {
      await BrowserSessionClient.changePassword(newPassword)
      newPassword = ""
      confirm = ""
      window.location.replace(signInAgainPath())
    } catch (failure) {
      error = BrowserSessionClient.failureMessage(failure, BrowserSessionClient.PASSWORD_CHANGE_FAILED)
    } finally {
      submitting = false
    }
  }
</script>

<svelte:head>
  <title>Choose a new password - {branding?.appName ?? "Admin Console"}</title>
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
    <section class="login-intro" aria-labelledby="change-intro-heading">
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
        <h1 id="change-intro-heading">Choose your own password</h1>
        <p>
          You signed in with a temporary password from your administrator. Set a new password to finish signing in.
          Nothing else in the console is available until you do.
        </p>
      </div>

      <p class="login-intro-footer">
        &copy; {new Date().getFullYear()} {branding?.appShortName || "Ellmgate"}
      </p>
    </section>

    <section class="login-form-column" aria-labelledby="change-form-heading">
      <div class="login-card">
        <div class="login-header">
          <h2 id="change-form-heading">Set a new password</h2>
          {#if email}
            <p>For {email}</p>
          {/if}
        </div>

        {#if resetNotice}
          <div class="change-reset-notice" role="status">
            An administrator ({resetNotice.resetBy ?? "unknown"}) reset your password on
            {formatResetTime(resetNotice.resetAt)}. If you did not ask for this, tell your organisation's security team.
          </div>
        {/if}

        {#if error}
          <div class="login-error" role="alert">
            <svg class="login-error-icon" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
            </svg>
            <span>{error}</span>
          </div>
        {/if}

        <form class="login-local-form" onsubmit={handleSubmit}>
          <input type="email" class="sr-only" value={email} autocomplete="username" readonly tabindex="-1" aria-hidden="true" />
          <label class="login-field">
            <span>New password</span>
            <input
              type="password"
              bind:value={newPassword}
              autocomplete="new-password"
              placeholder="At least 12 characters"
              minlength={MIN_PASSWORD_LENGTH}
              maxlength="128"
              required
            />
            {#if tooShort}
              <span class="change-field-note">Use at least 12 characters.</span>
            {/if}
          </label>
          <label class="login-field">
            <span>Confirm new password</span>
            <input
              type="password"
              bind:value={confirm}
              autocomplete="new-password"
              placeholder="Re-enter your new password"
              maxlength="128"
              required
            />
            {#if mismatch}
              <span class="change-field-note">Passwords do not match.</span>
            {/if}
          </label>
          <button type="submit" class="login-button" disabled={!canSubmit}>
            {submitting ? "Saving…" : "Set password"}
          </button>
        </form>

        <p class="login-hint">
          Do not reuse the temporary password. After you set it you will sign in again with your new password.
        </p>

        <div class="change-signout">
          <button type="button" class="change-signout-button" onclick={() => logout("logout")}>Sign out</button>
        </div>
      </div>
    </section>
  </main>
</div>

<style>
  .change-reset-notice {
    padding: 0.75rem 1rem;
    margin-bottom: 1.25rem;
    border-radius: 10px;
    border: 1px solid color-mix(in srgb, var(--ellmgate-warning, #f59e0b) 42%, transparent);
    background: color-mix(in srgb, var(--ellmgate-warning, #f59e0b) 12%, transparent);
    color: color-mix(in srgb, var(--ellmgate-warning, #f59e0b) 74%, var(--ellmgate-text, #f1f5f9));
    font-size: 0.8125rem;
    line-height: 1.45;
  }

  .change-field-note {
    font-size: 0.75rem;
    line-height: 1.3;
    color: var(--ellmgate-error, #ef4444);
  }

  .change-signout {
    display: flex;
    justify-content: center;
  }

  .change-signout-button {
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

  .change-signout-button:hover {
    opacity: 1;
  }
</style>
