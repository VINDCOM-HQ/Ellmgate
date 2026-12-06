<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { CircleCheck, Loader2, ShieldAlert, Sparkles } from "@lucide/svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { confirmDialog } from "#lib/dialogs.svelte.ts"
  import {
    MCP_OAUTH_APPLICATION_HELP,
    describeMcpOauthAutomaticRegistration,
    summariseMcpOauthRegistration,
  } from "./mcp-oauth-registration-copy"
  import {
    buildMcpOauthApplicationOptions,
    resolveMcpOauthApplicationChoice,
    selectedMcpOauthApplicationValue,
  } from "./mcp-oauth-application-choice"
  import {
    buildMcpOauthClientRemovalConfirmation,
    describeMcpOauthClientRegistration,
    describeMcpOauthClientRemovalOutcome,
    readMcpOauthClientRemovalResult,
    type McpOauthClientRemovalOutcome,
  } from "./mcp-oauth-client-lifecycle"
  import type { McpOauthClientSummary, McpOauthRegistrationPreview } from "./mcp-server-types"

  let {
    oauthClientId = $bindable(),
    oauthClients,
    loading,
    registration,
    issuerHint,
    linkedServerNames,
    onClientsChanged,
  }: {
    oauthClientId: string | null
    oauthClients: readonly McpOauthClientSummary[]
    loading: boolean
    registration: McpOauthRegistrationPreview | null
    issuerHint: string | null
    linkedServerNames: readonly string[]
    onClientsChanged: () => void | Promise<void>
  } = $props()

  const usableClients = $derived(oauthClients.filter((client) => client.usable))
  const applicationOptions = $derived(buildMcpOauthApplicationOptions(oauthClients))
  const linkedClient = $derived(usableClients.find((client) => client.id === oauthClientId) ?? null)
  const summary = $derived(summariseMcpOauthRegistration(registration))
  const registrationStatus = $derived(linkedClient ? describeMcpOauthClientRegistration(linkedClient) : null)

  let manualEntry = $state(false)
  let submitting = $state(false)
  let removing = $state(false)
  let removalNotice = $state<McpOauthClientRemovalOutcome | null>(null)
  let manualLabel = $state("")
  let manualIssuer = $state("")
  let manualClientId = $state("")
  let manualClientSecret = $state("")

  const summaryVisible = $derived(!linkedClient || summary.authorisationServerUnusable)
  const manualVisible = $derived(manualEntry || (!linkedClient && summary.manualRegistrationNeeded))
  const selectedApplication = $derived(selectedMcpOauthApplicationValue(oauthClientId, manualVisible))
  const automaticVisible = $derived(!oauthClientId && !manualVisible && summary.tone !== "action_required")
  const automaticNote = $derived(describeMcpOauthAutomaticRegistration(registration))
  const summaryClass = $derived(
    summary.tone === "action_required"
      ? "alert alert-warning"
      : summary.tone === "ready"
        ? "rounded-lg border border-[var(--ellmgate-border)] bg-[var(--ellmgate-surface)] px-3 py-2 text-sm text-[var(--ellmgate-text)]"
        : "rounded-lg border border-[var(--ellmgate-border)] px-3 py-2 text-sm text-[var(--ellmgate-text-secondary)]",
  )
  const manualComplete = $derived(
    manualLabel.trim().length > 0 && manualIssuer.trim().length > 0 && manualClientId.trim().length > 0,
  )

  $effect(() => {
    const discovered = registration?.issuer ?? issuerHint
    if (discovered && manualIssuer.trim().length === 0) manualIssuer = discovered
  })

  function chooseApplication(value: string) {
    const choice = resolveMcpOauthApplicationChoice(value)
    oauthClientId = choice.oauthClientId
    manualEntry = choice.manualEntry
    removalNotice = null
  }

  async function addManualApplication() {
    if (!manualComplete || submitting) return
    submitting = true
    try {
      const response = await consoleFetch("/api/v1/mcp-oauth-clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: manualLabel.trim(),
          issuer: manualIssuer.trim(),
          registrationMode: "pre_registered",
          clientId: manualClientId.trim(),
          ...(manualClientSecret.trim().length > 0
            ? { clientSecret: manualClientSecret.trim() }
            : { tokenEndpointAuthMethod: "none" }),
        }),
      })
      const body = await response.json().catch(() => null)
      if (!response.ok) {
        addToast(errorMessageOf(body, "The OAuth application could not be added."), "error")
        return
      }
      oauthClientId = body?.data?.id ?? null
      manualClientSecret = ""
      manualEntry = false
      removalNotice = null
      addToast("OAuth application added.")
      await onClientsChanged()
    } catch {
      addToast("The OAuth application could not be added.", "error")
    } finally {
      submitting = false
    }
  }

  async function removeOauthApplication() {
    const client = linkedClient
    if (!client || removing) return
    if (!(await confirmDialog(buildMcpOauthClientRemovalConfirmation(client)))) return

    removing = true
    removalNotice = null
    try {
      const response = await consoleFetch(`/api/v1/mcp-oauth-clients/${client.id}`, {
        method: "DELETE",
      })
      const body = await response.json().catch(() => null)
      const outcome = describeMcpOauthClientRemovalOutcome(
        readMcpOauthClientRemovalResult(response.status, body),
        linkedServerNames,
      )

      if (outcome.removed) oauthClientId = null
      if (outcome.tone === "success") addToast(outcome.message)
      else removalNotice = outcome
      if (outcome.removed) await onClientsChanged()
    } catch {
      removalNotice = { tone: "error", message: "The OAuth application could not be removed.", removed: false }
    } finally {
      removing = false
    }
  }
</script>

<div class="space-y-3 border-t border-[var(--ellmgate-border)] pt-3">
  {#if loading}
    <div class="inline-flex items-center gap-2 text-sm text-[var(--ellmgate-text-secondary)]">
      <Loader2 class="h-4 w-4 animate-spin" />
      Loading registered OAuth applications...
    </div>
  {:else}
    {#if summaryVisible}
      <div class={summaryClass} role="status">
        <div class="flex items-start gap-2">
          {#if summary.tone === "action_required"}
            <ShieldAlert class="mt-0.5 h-4 w-4 shrink-0" />
          {:else if summary.tone === "ready"}
            <CircleCheck class="mt-0.5 h-4 w-4 shrink-0 text-[var(--ellmgate-success)]" />
          {:else}
            <Sparkles class="mt-0.5 h-4 w-4 shrink-0" />
          {/if}
          <div class="min-w-0">
            <p class="font-medium">{summary.headline}</p>
            {#if summary.detail}
              <p class="mt-1 text-xs opacity-90">
                {summary.detail}
                {#if summary.providerGuide}
                  <a
                    href={summary.providerGuide.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    class="font-medium underline underline-offset-2">{summary.providerGuide.label}</a
                  >
                {/if}
              </p>
            {/if}
            {#if registration?.issuer}
              <p class="mt-1 font-mono text-xs opacity-75">Issuer {registration.issuer}</p>
            {/if}
          </div>
        </div>
      </div>
    {/if}

    <div>
      <label for="mcp-oauth-client" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">
        OAuth application
      </label>
      <select
        id="mcp-oauth-client"
        class="input-field"
        value={selectedApplication}
        onchange={(e) => chooseApplication(e.currentTarget.value)}
      >
        {#each applicationOptions as option (option.value)}
          <option value={option.value}>{option.label}</option>
        {/each}
      </select>
      <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">{MCP_OAUTH_APPLICATION_HELP}</p>
      {#if automaticVisible}
        <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">{automaticNote}</p>
      {/if}
    </div>

    {#if linkedClient && registrationStatus}
      <div class="space-y-2 rounded-lg border border-[var(--ellmgate-border)] p-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex min-w-0 items-center gap-2">
            <span class={registrationStatus.badgeClass}>{registrationStatus.label}</span>
            <span class="truncate text-sm text-[var(--ellmgate-text)]">{linkedClient.label}</span>
          </div>
          <button type="button" class="btn-ghost-destructive" disabled={removing} onclick={removeOauthApplication}>
            {removing ? "Removing..." : "Remove application"}
          </button>
        </div>
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">{registrationStatus.detail}</p>
      </div>
    {/if}

    {#if removalNotice}
      <div class="alert {removalNotice.tone === 'warning' ? 'alert-warning' : 'alert-error'}" role="alert">
        <p class="text-xs">{removalNotice.message}</p>
      </div>
    {/if}

    {#if manualVisible}
      <div class="space-y-3 rounded-lg border border-[var(--ellmgate-border)] p-3">
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">
          The redirect URI is the gateway's own callback, and it is set for you.
        </p>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label
              for="mcp-oauth-manual-label"
              class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Name</label
            >
            <input
              id="mcp-oauth-manual-label"
              type="text"
              value={manualLabel}
              placeholder="e.g. Salesforce"
              class="input-field text-sm"
              oninput={(e) => { manualLabel = e.currentTarget.value }}
            />
          </div>
          <div>
            <label
              for="mcp-oauth-manual-issuer"
              class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Issuer</label
            >
            <input
              id="mcp-oauth-manual-issuer"
              type="text"
              value={manualIssuer}
              placeholder="https://login.example.com"
              class="input-field font-mono text-sm"
              oninput={(e) => { manualIssuer = e.currentTarget.value }}
            />
          </div>
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label
              for="mcp-oauth-manual-client-id"
              class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Client ID</label
            >
            <input
              id="mcp-oauth-manual-client-id"
              type="text"
              value={manualClientId}
              class="input-field font-mono text-sm"
              oninput={(e) => { manualClientId = e.currentTarget.value }}
            />
          </div>
          <div>
            <label
              for="mcp-oauth-manual-client-secret"
              class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1"
            >
              Client secret
              <span class="font-normal">(blank for a public client)</span>
            </label>
            <input
              id="mcp-oauth-manual-client-secret"
              type="password"
              autocomplete="off"
              spellcheck="false"
              value={manualClientSecret}
              class="input-field font-mono text-sm"
              oninput={(e) => { manualClientSecret = e.currentTarget.value }}
            />
          </div>
        </div>
        <button
          type="button"
          class="btn-secondary"
          disabled={!manualComplete || submitting}
          onclick={addManualApplication}
        >
          {submitting ? "Adding..." : "Add application"}
        </button>
      </div>
    {/if}
  {/if}
</div>
