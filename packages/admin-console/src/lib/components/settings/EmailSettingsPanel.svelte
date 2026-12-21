<script lang="ts">
  import SettingsNotice from "#lib/components/settings/SettingsNotice.svelte"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { onMount } from "svelte"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import Toggle from "#lib/components/Toggle.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import type { MailSettings } from "@vindcom/platform-core/schemas/mail-settings"
  import {
    EMAIL_SETTINGS_HELP,
    EMAIL_TEST_HELP,
    buildEmailUpdate,
    emailFormFromSettings,
    emailTestResultMessage,
    needsPasswordAgain,
    portForSecurity,
    type EmailForm,
  } from "#lib/email-settings-form.ts"

  const ENDPOINT = "/api/v1/settings/email"
  const LOAD_FAILED = "Could not load the email settings."
  const SAVE_FAILED = "Could not save the email settings."
  const FORBIDDEN = "Only platform administrators can view or change the email settings."

  let settings = $state<MailSettings.Settings | null>(null)
  let form = $state<EmailForm | null>(null)
  let loading = $state(true)
  let saving = $state(false)
  let testing = $state(false)
  let errorMessage = $state("")
  let testMessage = $state<{ ok: boolean; message: string } | null>(null)

  const reenter = $derived(form && settings ? needsPasswordAgain(form, settings) : false)

  function statusMessage(status: number, fallback: string, body: unknown = null): string {
    if (status === 401 || status === 403) return FORBIDDEN
    return errorMessageOf(body, fallback)
  }

  function adopt(next: MailSettings.Settings) {
    settings = next
    form = emailFormFromSettings(next)
  }

  onMount(async () => {
    try {
      const response = await consoleFetch(ENDPOINT)
      if (!response.ok) throw new Error(statusMessage(response.status, LOAD_FAILED))
      adopt((await response.json()).data)
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : LOAD_FAILED
    } finally {
      loading = false
    }
  })

  function update(patch: Partial<EmailForm>) {
    if (form) form = { ...form, ...patch }
  }

  function changeSecurity(security: MailSettings.Security) {
    if (form) form = { ...form, security, port: portForSecurity(security, form.port) }
  }

  async function save() {
    if (!form || !settings) return
    const built = buildEmailUpdate(form, settings)
    if (!built.ok) {
      errorMessage = built.message
      return
    }
    saving = true
    errorMessage = ""
    try {
      const response = await consoleFetch(ENDPOINT, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(built.body),
      })
      const body = await response.json().catch(() => null)
      if (!response.ok) throw new Error(statusMessage(response.status, SAVE_FAILED, body))
      adopt(body.data)
      addToast("Email settings saved.")
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : SAVE_FAILED
    } finally {
      saving = false
    }
  }

  async function sendTest() {
    testing = true
    testMessage = null
    try {
      const response = await consoleFetch(`${ENDPOINT}/test-messages`, { method: "POST" })
      testMessage = emailTestResultMessage(response.status, await response.json().catch(() => null))
    } catch {
      testMessage = { ok: false, message: "Network error." }
    } finally {
      testing = false
    }
  }
</script>

{#if loading}
  <PanelSkeleton />
{:else if form && settings}
  <div class="card p-6 space-y-6">
    <div>
      <div class="text-xs font-semibold uppercase tracking-widest text-[var(--ellmgate-text-secondary)]">Email</div>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">{EMAIL_SETTINGS_HELP}</p>
    </div>

    {#if errorMessage}
      <SettingsNotice tone="error" role="alert">{errorMessage}</SettingsNotice>
    {/if}

    <div class="flex items-center justify-between py-1">
      <div>
        <span class="text-sm font-medium text-[var(--ellmgate-text)]">Send email</span>
        <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">When off, the console sends no email at all.</p>
      </div>
      <Toggle checked={form.enabled} label="Send email" onchange={(checked) => update({ enabled: checked })} />
    </div>

    <div class="grid gap-4 sm:grid-cols-3">
      <label class="block text-sm sm:col-span-2">
        <span class="font-medium text-[var(--ellmgate-text)]">Mail server</span>
        <input
          class="input-field mt-1.5 font-mono"
          type="text"
          placeholder="smtp.example.com"
          autocomplete="off"
          spellcheck="false"
          maxlength="253"
          value={form.host}
          oninput={(event) => update({ host: event.currentTarget.value })}
        />
      </label>
      <label class="block text-sm">
        <span class="font-medium text-[var(--ellmgate-text)]">Port</span>
        <input
          class="input-field mt-1.5 font-mono"
          type="number"
          inputmode="numeric"
          min="1"
          max="65535"
          value={form.port}
          oninput={(event) => update({ port: event.currentTarget.value })}
        />
      </label>
    </div>

    <fieldset class="space-y-2">
      <legend class="text-sm font-medium text-[var(--ellmgate-text)]">Security</legend>
      <label class="flex items-start gap-2 text-sm text-[var(--ellmgate-text)]">
        <input type="radio" name="email-security" class="mt-0.5" checked={form.security === "starttls"} onchange={() => changeSecurity("starttls")} />
        <span>
          STARTTLS
          <span class="block text-xs text-[var(--ellmgate-text-secondary)]">Connects in plain text, then upgrades to TLS before anything else is sent. Usually port 587. A server that does not offer STARTTLS is refused.</span>
        </span>
      </label>
      <label class="flex items-start gap-2 text-sm text-[var(--ellmgate-text)]">
        <input type="radio" name="email-security" class="mt-0.5" checked={form.security === "tls"} onchange={() => changeSecurity("tls")} />
        <span>
          TLS
          <span class="block text-xs text-[var(--ellmgate-text-secondary)]">Encrypted from the first byte. Usually port 465.</span>
        </span>
      </label>
    </fieldset>

    <fieldset class="space-y-3">
      <legend class="text-sm font-medium text-[var(--ellmgate-text)]">Sign-in</legend>
      <div class="flex items-center gap-2">
        {#if settings.passwordConfigured}
          <span class="badge badge-green">Password saved</span>
          <span class="text-xs text-[var(--ellmgate-text-secondary)]">The saved password is never shown. Enter a new one to replace it.</span>
        {:else}
          <span class="badge badge-gray">No password</span>
          <span class="text-xs text-[var(--ellmgate-text-secondary)]">Leave both empty for a relay that accepts the console without signing in.</span>
        {/if}
      </div>
      {#if reenter}
        <SettingsNotice tone="warning" role="status">
          The server, port or user name changed. Enter the password again so the saved one is not sent to a different server.
        </SettingsNotice>
      {/if}
      <div class="grid gap-4 sm:grid-cols-2">
        <label class="block text-sm">
          <span class="font-medium text-[var(--ellmgate-text)]">User name</span>
          <input
            class="input-field mt-1.5"
            type="text"
            autocomplete="off"
            spellcheck="false"
            maxlength="256"
            value={form.username}
            oninput={(event) => update({ username: event.currentTarget.value })}
          />
        </label>
        <label class="block text-sm">
          <span class="font-medium text-[var(--ellmgate-text)]">Password</span>
          <input
            class="input-field mt-1.5"
            type="password"
            autocomplete="new-password"
            maxlength="1024"
            value={form.password}
            oninput={(event) => update({ password: event.currentTarget.value })}
          />
        </label>
      </div>
      <p class="text-xs text-[var(--ellmgate-text-secondary)]">Clearing the user name also removes the saved password.</p>
    </fieldset>

    <div class="grid gap-4 sm:grid-cols-2">
      <label class="block text-sm">
        <span class="font-medium text-[var(--ellmgate-text)]">From address</span>
        <input
          class="input-field mt-1.5 font-mono"
          type="email"
          placeholder="console@example.com"
          autocomplete="off"
          maxlength="254"
          value={form.fromAddress}
          oninput={(event) => update({ fromAddress: event.currentTarget.value })}
        />
      </label>
      <label class="block text-sm">
        <span class="font-medium text-[var(--ellmgate-text)]">Reply-to address (optional)</span>
        <input
          class="input-field mt-1.5 font-mono"
          type="email"
          placeholder="security@example.com"
          autocomplete="off"
          maxlength="254"
          value={form.replyTo}
          oninput={(event) => update({ replyTo: event.currentTarget.value })}
        />
      </label>
    </div>

    <div class="flex justify-end">
      <button type="button" class="btn-primary" disabled={saving} onclick={save}>{saving ? "Saving..." : "Save email settings"}</button>
    </div>

    <div class="space-y-2 border-t border-[var(--ellmgate-border)] pt-4">
      <div class="flex items-center justify-between gap-3">
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">{EMAIL_TEST_HELP}</p>
        <button type="button" class="btn-secondary" disabled={testing || !settings.configured} onclick={sendTest}>
          {testing ? "Sending..." : "Send test email"}
        </button>
      </div>
      {#if !settings.configured}
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">Save the settings with email switched on to send a test.</p>
      {/if}
      {#if testMessage}
        <SettingsNotice tone={testMessage.ok ? "success" : "error"} role="status">{testMessage.message}</SettingsNotice>
      {/if}
    </div>
  </div>
{:else}
  <SettingsNotice tone="error" role="alert">{errorMessage || LOAD_FAILED}</SettingsNotice>
{/if}
