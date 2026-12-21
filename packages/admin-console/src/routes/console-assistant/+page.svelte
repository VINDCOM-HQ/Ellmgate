<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { assistantClient } from "#lib/components/assistant/assistant-client.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import Sheet from "#lib/components/Sheet.svelte"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import {
    assessPersonaForConsoleAssistant,
    eligibilityLabel,
    isPersonaEligibleForConsoleAssistant,
  } from "#lib/console-assistant-eligibility.ts"
  import { notifyConsoleAssistantChanged } from "#lib/console-assistant-events.ts"
  import { notifyGettingStartedChanged } from "#lib/getting-started/events.ts"
  import LicenseUpgradeBanner from "#lib/components/LicenseUpgradeBanner.svelte"
  import type { FeatureAccess } from "@vindcom/platform-core/schemas/license-access"
  import { CircleHelp, X, Bot, BookOpen, ExternalLink } from "@lucide/svelte"

  interface Persona {
    id: string
    name: string
    description: string | null
    mode: string
    modelStrategy: string
    model: string | null
    enabled: boolean
  }

  type AssistantStatusReason =
    | "not_configured"
    | "misconfigured"
    | "no_permission"
    | "no_model"
    | "license_required"

  interface AssistantStatus {
    licensed?: boolean
    ready: boolean
    reason?: AssistantStatusReason
    message?: string
    personaName?: string | null
    providerId?: string
    modelId?: string
  }

  interface DocSource {
    id: string
    name: string
    url: string
  }

  let personas: Persona[] = $state([])
  let assignedPersonaName: string | null = $state(null)
  let selectedPersonaName: string = $state("")
  let status = $state<AssistantStatus | null>(null)
  let loading = $state(true)
  let saving = $state(false)
  let showHelp = $state(false)
  let docSources: DocSource[] = $state([])
  let docName = $state("")
  let docUrl = $state("")
  let docSaving = $state(false)
  let docError = $state("")

  const isAdmin = $derived(page.data.permissionFlags?.manage_platform === true)

  const consoleAssistantAccess = $derived(
    (page.data.licenseFeatureAccess?.consoleAssistant ?? "needs_community") as FeatureAccess,
  )

  const consoleAssistantLicensed = $derived(consoleAssistantAccess === "available")

  const licenseBlocked = $derived(!consoleAssistantLicensed || status?.reason === "license_required")

  const eligiblePersonas = $derived(
    personas.filter((persona) => isPersonaEligibleForConsoleAssistant(persona)),
  )

  const ineligiblePersonas = $derived(
    personas.filter((persona) => !isPersonaEligibleForConsoleAssistant(persona)),
  )

  const statusBadgeClass = $derived.by(() => {
    if (!consoleAssistantLicensed || status?.reason === "license_required") return "badge-amber"
    if (!status) return "badge-gray"
    if (status.ready) return "badge-green"
    if (status.reason === "not_configured") return "badge-gray"
    return "badge-amber"
  })

  const statusLabel = $derived.by(() => {
    if (!consoleAssistantLicensed) {
      if (consoleAssistantAccess === "unavailable") return "License unavailable"
      return "Activation required"
    }
    if (!status) return "Unknown"
    if (status.ready) return "Ready"
    switch (status.reason) {
      case "license_required":
        return "Activation required"
      case "not_configured":
        return "Not configured"
      case "misconfigured":
        return "Misconfigured"
      case "no_permission":
        return "No access"
      case "no_model":
        return "No model"
      default:
        return "Unavailable"
    }
  })

  function statusFixHint(current: AssistantStatus): string {
    if (current.ready) return ""
    switch (current.reason) {
      case "not_configured":
        return isAdmin
          ? "Select a persona below and save to enable the assistant."
          : "Ask an administrator to configure the console assistant."
      case "misconfigured":
        return "The assigned persona is missing, disabled, or invalid. Choose another persona or fix it on the Personas page."
      case "no_permission":
        return "Your role is not allowed to use the assigned persona. Update persona permissions on the Personas page."
      case "no_model":
        return "The persona model is unavailable for your role. Check Models and persona model strategy."
      default:
        return current.message ?? ""
    }
  }

  async function loadTenantAssignment() {
    const response = await consoleFetch("/api/v1/tenant")
    if (!response.ok) return
    const data = await response.json()
    assignedPersonaName = data.data?.consoleAssistantPersonaName ?? null
    selectedPersonaName = assignedPersonaName ?? ""
  }

  async function loadPersonas() {
    const response = await consoleFetch("/api/v1/personas")
    if (!response.ok) return
    const data = await response.json()
    personas = data.data ?? []
  }

  async function loadStatus() {
    try {
      status = await assistantClient.status()
    } catch {
      status = { ready: false, reason: "not_configured", message: "Unable to load assistant status." }
    }
  }

  async function saveAssignment() {
    saving = true
    try {
      const nextName = selectedPersonaName.length > 0 ? selectedPersonaName : null
      const response = await consoleFetch("/api/v1/tenant", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ consoleAssistantPersonaName: nextName }),
      })
      if (response.ok) {
        assignedPersonaName = nextName
        addToast(nextName ? `Console assistant set to "${nextName}".` : "Console assistant assignment cleared.")
        notifyConsoleAssistantChanged()
        notifyGettingStartedChanged({ source: "task" })
        await loadStatus()
      } else {
        const err = await response.json().catch(() => ({ error: "Failed to save console assistant settings." }))
        addToast(errorMessageOf(err, "Failed to save console assistant settings."), "error")
      }
    } catch {
      addToast("Failed to save console assistant settings.", "error")
    } finally {
      saving = false
    }
  }

  async function clearAssignment() {
    selectedPersonaName = ""
    await saveAssignment()
  }

  async function loadDocSources() {
    const response = await consoleFetch("/api/v1/assistant/doc-sources")
    if (!response.ok) return
    const data = await response.json()
    docSources = data.data?.sources ?? []
  }

  async function addDocSource() {
    docSaving = true
    docError = ""
    try {
      const response = await consoleFetch("/api/v1/assistant/doc-sources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: docName, url: docUrl }),
      })
      if (!response.ok) {
        const err = await response.json().catch(() => ({}))
        docError = errorMessageOf(err, "Could not add that page.")
        return
      }
      docName = ""
      docUrl = ""
      await loadDocSources()
    } catch {
      docError = "Could not add that page."
    } finally {
      docSaving = false
    }
  }

  async function removeDocSource(source: DocSource) {
    docSaving = true
    docError = ""
    try {
      const response = await consoleFetch(`/api/v1/assistant/doc-sources/${source.id}`, { method: "DELETE" })
      if (!response.ok) {
        const err = await response.json().catch(() => ({}))
        docError = errorMessageOf(err, "Could not remove that page.")
        return
      }
      await loadDocSources()
    } catch {
      docError = "Could not remove that page."
    } finally {
      docSaving = false
    }
  }

  onMount(async () => {
    try {
      const loads = [loadTenantAssignment(), loadPersonas(), loadStatus()]
      if (isAdmin && consoleAssistantLicensed) loads.push(loadDocSources())
      await Promise.all(loads)
    } finally {
      loading = false
    }
  })
</script>

<svelte:head>
  <title>Console Assistant - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <div class="flex items-center justify-between">
    <div>
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Console Assistant</h1>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
        Configure the AI assistant panel available from the top bar across the admin console.
      </p>
    </div>
    <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="About console assistant">
      <CircleHelp class="h-4 w-4" />
    </button>
  </div>

  <LicenseUpgradeBanner access={consoleAssistantAccess} featureLabel="Console assistant" />

  {#if loading}
    <PanelSkeleton />
  {:else}
    <div class="card p-6 space-y-4">
      <div class="flex items-center justify-between gap-4">
        <div class="flex items-center gap-2">
          <Bot class="h-5 w-5 text-[var(--ellmgate-text-secondary)]" />
          <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Status</h2>
        </div>
        <span class="badge {statusBadgeClass}">{statusLabel}</span>
      </div>

      {#if status?.ready}
        <p class="text-sm text-[var(--ellmgate-text-secondary)]">
          The assistant is ready for your account using persona
          <span class="font-mono text-xs">{status.personaName}</span>
          with model
          <span class="font-mono text-xs">{status.providerId}/{status.modelId}</span>.
        </p>
        <div class="flex flex-wrap gap-2">
          <a href="/personas" class="btn-ghost inline-flex items-center gap-1">
            Edit persona <ExternalLink class="h-3 w-3" />
          </a>
          <a href="/models" class="btn-ghost inline-flex items-center gap-1">
            Edit models <ExternalLink class="h-3 w-3" />
          </a>
        </div>
      {:else if licenseBlocked}
        <div class="space-y-3">
          {#if consoleAssistantAccess === "needs_community"}
            <p class="text-sm text-[var(--ellmgate-text-secondary)]">
              The console assistant is included with a free Community activation. After activation you can assign a persona here and open the assistant from the top bar on any admin console page.
            </p>
            <ul class="list-disc space-y-1 pl-5 text-sm text-[var(--ellmgate-text-secondary)]">
              <li>Top-bar AI panel for administrators</li>
              <li>Persona-based prompts, models, and permissions</li>
              <li>Same persona system used across the admin console</li>
            </ul>
          {:else}
            <p class="text-sm text-[var(--ellmgate-text-secondary)]">
              License verification is stale or unavailable. Renew activation on the License page to restore console assistant access.
            </p>
          {/if}
          <a href="/license" class="btn-primary inline-flex w-fit">
            {consoleAssistantAccess === "unavailable" ? "Review license" : "Activate Community"}
          </a>
        </div>
      {:else if status}
        <p class="text-sm text-[var(--ellmgate-text-secondary)]">{status.message}</p>
        <p class="text-sm text-[var(--ellmgate-text-secondary)]">{statusFixHint(status)}</p>
        {#if status.reason === "no_permission" || status.reason === "no_model" || status.reason === "misconfigured"}
          <div class="flex flex-wrap gap-2">
            <a href="/personas" class="btn-ghost inline-flex items-center gap-1">
              Personas <ExternalLink class="h-3 w-3" />
            </a>
            <a href="/models" class="btn-ghost inline-flex items-center gap-1">
              Models <ExternalLink class="h-3 w-3" />
            </a>
          </div>
        {/if}
      {/if}
    </div>

    {#if isAdmin && consoleAssistantLicensed}
      <div class="card p-6 space-y-5">
        <div>
          <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Persona assignment</h2>
          <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
            Choose which persona powers the console assistant. Prompt, model, and permissions are edited on the Personas page.
          </p>
        </div>

        <div>
          <label for="console-assistant-persona" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1.5">
            Assigned persona
          </label>
          <select
            id="console-assistant-persona"
            class="input-field w-full max-w-md"
            bind:value={selectedPersonaName}
          >
            <option value="">None (disabled)</option>
            {#if eligiblePersonas.length > 0}
              <optgroup label="Eligible">
                {#each eligiblePersonas as persona (persona.id)}
                  <option value={persona.name}>{persona.name}</option>
                {/each}
              </optgroup>
            {/if}
            {#if ineligiblePersonas.length > 0}
              <optgroup label="Ineligible">
                {#each ineligiblePersonas as persona (persona.id)}
                  <option value={persona.name} disabled>
                    {persona.name} — {eligibilityLabel(assessPersonaForConsoleAssistant(persona))}
                  </option>
                {/each}
              </optgroup>
            {/if}
          </select>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <button class="btn-primary" disabled={saving} onclick={() => { void saveAssignment() }}>
            {saving ? "Saving…" : "Save assignment"}
          </button>
          {#if assignedPersonaName}
            <button class="btn-ghost" disabled={saving} onclick={() => { void clearAssignment() }}>
              Clear assignment
            </button>
          {/if}
          <a href="/personas" class="btn-ghost inline-flex items-center gap-1">
            Create persona <ExternalLink class="h-3.5 w-3.5" />
          </a>
        </div>

        {#if personas.length === 0}
          <p class="text-sm text-[color-mix(in_srgb,var(--ellmgate-warning)_60%,var(--ellmgate-text))]">
            No personas exist yet. Create one with a fixed or routed model strategy before assigning the console assistant.
          </p>
        {/if}
      </div>

      <div class="card p-6 space-y-5">
        <div class="flex items-center gap-2">
          <BookOpen class="h-5 w-5 text-[var(--ellmgate-text-secondary)]" />
          <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Documentation</h2>
        </div>
        <p class="text-sm text-[var(--ellmgate-text-secondary)]">
          The assistant searches the official Ellmgate docs and any pages you add here. It cites only these sources.
        </p>
        <div class="flex items-center justify-between gap-3 border-b border-[var(--border)] pb-3">
          <div class="min-w-0">
            <p class="text-sm font-medium text-[var(--ellmgate-text)]">Ellmgate docs</p>
            <a
              href="https://docs.ellmgate.ai"
              class="mt-0.5 block truncate text-sm text-[var(--ellmgate-text-secondary)] underline underline-offset-2"
              target="_blank"
              rel="noreferrer"
            >https://docs.ellmgate.ai</a>
          </div>
          <span class="badge badge-green shrink-0">Included</span>
        </div>
        <form
          class="grid gap-3 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto] sm:items-end"
          onsubmit={(event) => {
            event.preventDefault()
            void addDocSource()
          }}
        >
          <div>
            <label for="console-assistant-doc-name" class="mb-1.5 block text-sm font-medium text-[var(--ellmgate-text)]">
              Name
            </label>
            <input
              id="console-assistant-doc-name"
              class="input-field w-full"
              maxlength="80"
              bind:value={docName}
              autocomplete="off"
            />
          </div>
          <div>
            <label for="console-assistant-doc-url" class="mb-1.5 block text-sm font-medium text-[var(--ellmgate-text)]">
              Page URL
            </label>
            <input
              id="console-assistant-doc-url"
              class="input-field w-full"
              type="url"
              inputmode="url"
              maxlength="2048"
              placeholder="https://"
              bind:value={docUrl}
              autocomplete="off"
              spellcheck="false"
            />
          </div>
          <button class="btn-primary" type="submit" disabled={docSaving || docName.trim().length === 0 || docUrl.trim().length === 0}>
            {docSaving ? "Saving…" : "Add page"}
          </button>
        </form>
        {#if docError}
          <p class="text-sm text-[var(--ellmgate-error)]" role="alert">{docError}</p>
        {/if}
        {#if docSources.length === 0}
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">
            No extra pages. The assistant still searches the official docs.
          </p>
        {:else}
          <ul class="divide-y divide-[var(--border)]">
            {#each docSources as source (source.id)}
              <li class="flex items-center justify-between gap-3 py-3">
                <div class="min-w-0">
                  <p class="text-sm font-medium text-[var(--ellmgate-text)]">{source.name}</p>
                  <a
                    href={source.url}
                    class="mt-0.5 block truncate text-sm text-[var(--ellmgate-text-secondary)] underline underline-offset-2"
                    target="_blank"
                    rel="noreferrer"
                  >{source.url}</a>
                </div>
                <button class="btn-ghost shrink-0" type="button" disabled={docSaving} onclick={() => { void removeDocSource(source) }}>
                  Remove
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    {/if}
  {/if}
</div>

<Sheet bind:open={showHelp} title="Console Assistant" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        The console assistant is an AI panel in the admin console top bar. It uses the same persona system as fleet agents for prompt, model, and access control. A <strong class="text-[var(--ellmgate-text)]">Community license</strong> (or higher) is required.
      </p>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-2">Status Card</h3>
        <p class="text-[var(--ellmgate-text-secondary)] mb-2">The badge reflects current readiness:</p>
        <ul class="list-disc pl-5 space-y-1 text-[var(--ellmgate-text-secondary)]">
          <li><strong class="text-[var(--ellmgate-text)]">Ready</strong> &mdash; persona assigned and model available for your account</li>
          <li><strong class="text-[var(--ellmgate-text)]">Activation required</strong> &mdash; Community license not active or verification stale</li>
          <li><strong class="text-[var(--ellmgate-text)]">Not configured</strong> &mdash; no persona assigned yet</li>
          <li><strong class="text-[var(--ellmgate-text)]">Misconfigured</strong> &mdash; assigned persona missing, disabled, or invalid</li>
          <li><strong class="text-[var(--ellmgate-text)]">No access</strong> &mdash; your role cannot use the assigned persona</li>
          <li><strong class="text-[var(--ellmgate-text)]">No model</strong> &mdash; persona model unavailable for your role</li>
        </ul>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-2">Configuration</h3>
        <ol class="list-decimal list-inside space-y-1 text-[var(--ellmgate-text-secondary)]">
          <li>Activate Community on the License page if needed.</li>
          <li>Create or edit a persona on the Personas page (fixed or routed model, permissions JSON).</li>
          <li>Ensure the model exists and is enabled on the Models page.</li>
          <li>Assign the persona on <strong class="text-[var(--ellmgate-text)]">this page</strong> (Console Assistant) &mdash; not under System navigation.</li>
        </ol>
        <p class="mt-2 text-[var(--ellmgate-text-secondary)]">Only administrators see the Persona assignment and Documentation cards. Non-admins see status and fix hints only.</p>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-2">Documentation</h3>
        <p class="text-[var(--ellmgate-text-secondary)]">
          Official Ellmgate docs stay included. Add an https page when the assistant should read and cite that page as well. Private addresses are refused. The assistant cites only the official docs and the pages listed here.
        </p>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-2">Persona Eligibility</h3>
        <p class="text-[var(--ellmgate-text-secondary)]">
          The dropdown groups personas as <strong class="text-[var(--ellmgate-text)]">Eligible</strong> or <strong class="text-[var(--ellmgate-text)]">Ineligible</strong>. Only enabled primary or all-mode personas with fixed or routed model strategies can be assigned. Sub-agents, inherit, and user-choice strategies appear as ineligible with a reason label.
        </p>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { showHelp = false }}>Got it</button></div>
  {/snippet}
</Sheet>
