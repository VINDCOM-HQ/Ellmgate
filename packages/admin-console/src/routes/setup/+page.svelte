<script lang="ts">
  import { BrowserSessionClient } from "#lib/browser-session-client.ts"
  import { imageFallback } from "#lib/image-fallback.ts"
  import { SetupForm } from "#lib/setup-form.ts"
  import { onMount, type ComponentProps } from "svelte"
  import { page } from "$app/state"
  import { goto } from "$app/navigation"
  import TronGrid from "#lib/components/TronGrid.svelte"
  import RecoveryKeySheet from "#lib/components/RecoveryKeySheet.svelte"
  import "#lib/styles/auth.css"

  let setupCode = $state("")
  let email = $state("")
  let password = $state("")
  let confirm = $state("")
  let submitting = $state(false)
  let error = $state<string | null>(null)
  let logoError = $state(false)
  let recoverySheet = $state<ComponentProps<typeof RecoveryKeySheet>["sheet"] | null>(null)
  let recoveryPending = $state(false)

  const branding = $derived(page.data.branding)
  const passwordNote = $derived(SetupForm.passwordNote(password))
  const mismatch = $derived(confirm.length > 0 && password !== confirm)
  const canSubmit = $derived(SetupForm.canSubmit({ setupCode, email, password, confirm }, submitting))

  onMount(() => {
    if (page.data.authMode !== "local" || page.data.setupCompleted) {
      goto("/login", { replace: true })
    }
  })

  async function handleSetup(e: Event) {
    e.preventDefault()
    error = null
    const issue = SetupForm.issue({ setupCode, email, password, confirm })
    if (issue) {
      error = issue
      return
    }
    submitting = true
    try {
      const result = await BrowserSessionClient.completeSetup({ email, password, setupCode: setupCode.trim() })
      password = ""
      confirm = ""
      setupCode = ""
      if (result.recovery) {
        recoverySheet = result.recovery
        return
      }
      if (result.recoveryPending) {
        recoveryPending = true
        return
      }
      window.location.replace("/")
    } catch (failure) {
      error = BrowserSessionClient.failureMessage(failure, BrowserSessionClient.SETUP_FAILED)
    } finally {
      submitting = false
    }
  }
</script>

<svelte:head>
  <title>Set up - {branding?.appName ?? "Admin Console"}</title>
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
    <section class="login-intro" aria-labelledby="setup-intro-heading">
      <div class="login-product-id">
        <div class="login-product-copy">
          <img
            src="/assets/branding/full-logo-light.svg"
            alt="Ellmgate"
            class="login-product-fulllogo"
            draggable={false}
          />
          <span class="login-product-subtitle">First-run setup</span>
        </div>
      </div>

      <span class="setup-badge">Community edition</span>

      <div class="login-intro-copy">
        <h1 id="setup-intro-heading">Welcome to {branding?.appShortName ?? "Ellmgate"}</h1>
        <p>You're a few steps from a running console. Start by creating the administrator account that owns this deployment.</p>
      </div>

      <ol class="setup-steps">
        <li class="setup-step-current">Create your administrator account</li>
        <li>Activate your Community licence</li>
        <li>Add a model and start building</li>
      </ol>

      <p class="login-intro-footer">
        &copy; {new Date().getFullYear()} {branding?.appShortName || "Ellmgate"}
      </p>
    </section>

    <section class="login-form-column" aria-labelledby="setup-form-heading">
      <div class="login-card">
        <div class="login-header">
          <h2 id="setup-form-heading">Create your administrator account</h2>
          <p>This is the single owner account for the Community edition.</p>
        </div>

        {#if recoverySheet}
          <RecoveryKeySheet
            sheet={recoverySheet}
            confirmLabel="Continue to the console"
            embedded
            onConfirmed={() => {
              recoverySheet = null
              window.location.replace("/")
            }}
          />
        {:else if recoveryPending}
          <div class="login-error" role="alert">
            <span>
              Your account was created, but the recovery key could not be generated. Generate it from the Encryption
              page before enrolling devices.
            </span>
          </div>
          <button type="button" class="login-button" onclick={() => window.location.replace("/")}>
            Continue to the console
          </button>
        {:else}
        {#if error}
          <div class="login-error">
            <svg class="login-error-icon" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
            </svg>
            <span>{error}</span>
          </div>
        {/if}

        <form class="login-local-form" onsubmit={handleSetup}>
          <label class="login-field">
            <span>Setup code</span>
            <input
              type="text"
              bind:value={setupCode}
              autocomplete="one-time-code"
              autocapitalize="characters"
              spellcheck="false"
              placeholder="XXXX-XXXX-XXXX-XXXX"
              aria-describedby="setup-code-hint"
              required
            />
            <span id="setup-code-hint" class="setup-field-note">
              The console printed a one-time setup code to its log when it started. Run
              <code>docker logs &lt;console&gt;</code> to find the code.
            </span>
          </label>
          <label class="login-field">
            <span>Email</span>
            <input type="email" bind:value={email} autocomplete="username" placeholder="you@example.com" required />
          </label>
          <label class="login-field">
            <span>Password</span>
            <input
              type="password"
              bind:value={password}
              autocomplete="new-password"
              placeholder="12 to 128 characters"
              aria-invalid={passwordNote !== null}
              required
            />
            {#if passwordNote}
              <span class="setup-field-note setup-field-warn" role="alert">{passwordNote}</span>
            {/if}
          </label>
          <label class="login-field">
            <span>Confirm password</span>
            <input type="password" bind:value={confirm} autocomplete="new-password" placeholder="Re-enter your password" required />
            {#if mismatch}
              <span class="setup-field-note setup-field-warn">Passwords do not match.</span>
            {/if}
          </label>
          <button type="submit" class="login-button" disabled={!canSubmit}>
            {submitting ? "Creating…" : "Create owner account"}
          </button>
        </form>

        <p class="login-hint">12 to 128 characters, stored with Argon2id. You can add more users after activating a licence.</p>
        {/if}
      </div>

      <p class="login-footer">
        Community edition
      </p>
    </section>
  </main>
</div>

<style>
  .setup-badge {
    display: inline-flex;
    align-items: center;
    align-self: flex-start;
    padding: 0.25rem 0.65rem;
    border-radius: 999px;
    font-size: 0.6875rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    background: color-mix(in srgb, var(--ellmgate-primary, #3fbf8f) 15%, transparent);
    color: var(--ellmgate-primary, #3fbf8f);
    border: 1px solid color-mix(in srgb, var(--ellmgate-primary, #3fbf8f) 30%, transparent);
  }

  .setup-steps {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.875rem;
    counter-reset: step;
  }

  .setup-steps li {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    font-size: 0.875rem;
    color: #94a3b8;
    line-height: 1.4;
  }

  .setup-steps li::before {
    counter-increment: step;
    content: counter(step);
    flex-shrink: 0;
    width: 1.5rem;
    height: 1.5rem;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 0.75rem;
    font-weight: 700;
    background: color-mix(in srgb, var(--ellmgate-primary, #3fbf8f) 14%, transparent);
    color: var(--ellmgate-primary, #3fbf8f);
    border: 1px solid color-mix(in srgb, var(--ellmgate-primary, #3fbf8f) 30%, transparent);
  }

  .setup-step-current {
    color: #f1f5f9;
    font-weight: 600;
  }

  .setup-step-current::before {
    background: var(--ellmgate-primary, #3fbf8f);
    color: var(--primary-foreground, #06281c);
    border-color: transparent;
  }

  .setup-field-note {
    font-size: 0.75rem;
    line-height: 1.3;
  }

  .setup-field-warn {
    color: var(--ellmgate-error, #ef4444);
  }
</style>
