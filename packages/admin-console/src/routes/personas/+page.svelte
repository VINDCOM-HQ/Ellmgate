<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import LoadingSkeleton from "#lib/components/LoadingSkeleton.svelte"
  import { onMount } from "svelte"
  import { goto } from "$app/navigation"
  import { page } from "$app/state"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { notifyGettingStartedChanged } from "#lib/getting-started/events.ts"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import { CircleHelp, Drama, Plus } from "@lucide/svelte"
  import EmptyState from "#lib/components/EmptyState.svelte"
  import type { AppDefaultAgents } from "@vindcom/platform-core/schemas/app-default-agents"
  import AgentDefaultsCard from "./AgentDefaultsCard.svelte"
  import BuiltInAgentsCard from "./BuiltInAgentsCard.svelte"
  import ImprovementTargetingCard from "./ImprovementTargetingCard.svelte"
  import { BuiltInAgents } from "#lib/built-in-agents.ts"
  import type { AudienceTargets } from "#lib/personas/availability-form.ts"
  import type { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
  import type { ImprovementTargeting } from "@vindcom/platform-core/schemas/improvement-targeting"
  import PersonasHelp from "./PersonasHelp.svelte"
  import { modelKey, type ModelEntry, type StoredRoutingRule } from "./persona-form"
  import EditionLimitNote from "#lib/components/edition/EditionLimitNote.svelte"
  import PausedBadge from "#lib/components/edition/PausedBadge.svelte"
  import { loadEditionLimit, pausedSet } from "#lib/edition-limit-client.ts"
  import { editionLimitView, type EditionLimitUsage } from "#lib/edition-limits.ts"
  import { PersonaActivityView } from "#lib/personas/persona-activity-view.ts"

  interface Permission {
    [key: string]: string | Record<string, string>
  }

  interface Persona {
    id: string
    name: string
    description: string | null
    specialty: string | null
    mode: string
    prompt: string
    color: string | null
    hidden: boolean
    modelStrategy: string
    model: ModelEntry | null
    routingRules: StoredRoutingRule[]
    permission: Permission
    formerBuiltIn?: boolean
    enabled: boolean
  }

  let {
    data,
  }: {
    data: {
      personas: Persona[]
      defaultPersonaName: string | null
      consoleAssistantPersonaName: string | null
      disabledNativeAgents: string[]
      defaultAgents: AppDefaultAgents.Settings
      enterpriseToolCategories: { id: string; label: string; description: string }[]
      availability: Record<string, AgentHarness.Availability>
      improvementPolicy: ImprovementTargeting.Stored | null
      audience: AudienceTargets
      spend: Record<string, PersonaActivityView.Totals> | null
      canManage: boolean
      canSwitch: boolean
    }
  } = $props()

  const showSpend = $derived(data.spend !== null)
  const columnCount = $derived(showSpend ? 8 : 7)

  const editHref = (persona: Persona): string =>
    BuiltInAgents.hasRow(persona.name)
      ? `/personas/built-in/${encodeURIComponent(persona.name)}`
      : `/personas/${encodeURIComponent(persona.id)}`


  let personas = $state<Persona[]>([])
  const agentNames = $derived([...new Set([...BuiltInAgents.NAMES, ...personas.map((persona) => persona.name)])])
  let defaultPersonaName = $state<string | null>(null)
  let consoleAssistantPersonaName = $state<string | null>(null)
  let disabledNativeAgents = $state<string[]>([])
  let defaultAgents = $state<AppDefaultAgents.Settings>({})
  let loading = $state(false)
  let loadError = $state<string | null>(null)
  let confirmDeleteOpen = $state(false)
  let personaPendingDelete: Persona | null = $state(null)
  let showHelp = $state(false)
  let editionLimit = $state<EditionLimitUsage | null>(null)
  const limitView = $derived(editionLimitView(editionLimit))
  const pausedPersonaIds = $derived(pausedSet(editionLimit))

  async function refreshEditionLimit() {
    editionLimit = await loadEditionLimit(consoleFetch, "customPersonas")
  }

  async function loadPersonas(): Promise<boolean> {
    loading = true
    loadError = null
    try {
      const response = await consoleFetch("/api/v1/personas")
      if (!response.ok) {
        const err = await response.json().catch(() => ({ error: "Failed to load personas." }))
        const message = errorMessageOf(err, `Failed to load personas (${response.status})`)
        loadError = message
        addToast(message, "error")
        return false
      }
      const body = await response.json()
      personas = Array.isArray(body.data) ? body.data : []
      return true
    } catch {
      loadError = "Failed to load personas."
      addToast(loadError, "error")
      return false
    } finally {
      loading = false
    }
  }

  async function loadTenantDefault() {
    try {
      const response = await consoleFetch("/api/v1/tenant")
      if (response.ok) {
        const data = await response.json()
        defaultPersonaName = data.data?.defaultPersonaName ?? null
        consoleAssistantPersonaName = data.data?.consoleAssistantPersonaName ?? null
        disabledNativeAgents = data.data?.disabledNativeAgents ?? []
        defaultAgents = data.data?.defaultAgents ?? {}
      }
    } catch {
    }
  }

  async function setAsDefault(name: string) {
    try {
      const response = await consoleFetch("/api/v1/tenant", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ defaultPersonaName: name }),
      })
      if (response.ok) {
        defaultPersonaName = name
        addToast(`Default persona set to "${name}".`)
        await refreshEditionLimit()
      } else {
        const err = await response.json().catch(() => ({ error: "Failed to set default persona." }))
        addToast(errorMessageOf(err, "Failed to set default persona."), "error")
      }
    } catch {
      addToast("Failed to set default persona.", "error")
    }
  }

  onMount(async () => {
    personas = [...data.personas]
    defaultPersonaName = data.defaultPersonaName
    consoleAssistantPersonaName = data.consoleAssistantPersonaName
    disabledNativeAgents = data.disabledNativeAgents ?? []
    defaultAgents = data.defaultAgents ?? {}
    await refreshEditionLimit()
  })

  $effect(() => {
    personas = [...data.personas]
    defaultPersonaName = data.defaultPersonaName
    consoleAssistantPersonaName = data.consoleAssistantPersonaName
    disabledNativeAgents = data.disabledNativeAgents ?? []
    defaultAgents = data.defaultAgents ?? {}
    loadError = null
  })

  async function handleDelete() {
    const target = personaPendingDelete
    if (!target) return
    try {
      const response = await consoleFetch(`/api/v1/personas/${target.id}`, {
        method: "DELETE",
      })
      if (response.ok) {
        personas = personas.filter((p) => p.id !== target.id)
        if (defaultPersonaName === target.name) {
          await consoleFetch("/api/v1/tenant", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ defaultPersonaName: null }),
          })
          defaultPersonaName = null
        }
        addToast("Persona deleted.")
        notifyGettingStartedChanged({ source: "task" })
        await loadTenantDefault()
        await refreshEditionLimit()
      } else {
        addToast("Failed to delete persona.", "error")
      }
    } catch {
      addToast("Failed to delete persona.", "error")
    } finally {
      confirmDeleteOpen = false
      personaPendingDelete = null
    }
  }

  async function handleToggle(persona: Persona) {
    try {
      const newEnabled = !persona.enabled
      const response = await consoleFetch(`/api/v1/personas/${persona.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: newEnabled }),
      })
      if (response.ok) {
        personas = personas.map((p) => p.id === persona.id ? { ...p, enabled: newEnabled } : p)
        if (!newEnabled && defaultPersonaName === persona.name) {
          await consoleFetch("/api/v1/tenant", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ defaultPersonaName: null }),
          })
          defaultPersonaName = null
        }
        await loadTenantDefault()
      }
    } catch {
      addToast("Failed to toggle persona.", "error")
    }
  }

  const modeLabels: Record<string, string> = {
    primary: "Primary",
    subagent: "Sub-agent",
    all: "All",
  }
</script>

<svelte:head>
  <title>Personas - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <div class="flex items-center justify-between">
    <div>
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Agent Personas</h1>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">Define AI personas that are distributed to all enterprise agents. Users cannot override or delete managed personas.</p>
    </div>
    <div class="flex items-center gap-2">
      <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How to configure personas">
        <CircleHelp class="h-4 w-4" />
      </button>
      {#if limitView.addLocked}
        <button type="button" class="btn-primary flex items-center gap-2 order-[900]" disabled title={limitView.lockedLine ?? undefined}><Plus class="h-4 w-4" /> Add Persona</button>
      {:else}
        <a href="/personas/new" class="btn-primary flex items-center gap-2 order-[900]"><Plus class="h-4 w-4" /> Add Persona</a>
      {/if}
    </div>
  </div>
  <EditionLimitNote usage={editionLimit} />

  <div class="card overflow-hidden">
    <div class="overflow-x-auto">
    <table class="data-table">
      <thead>
        <tr>
          <th>Name</th>
          <th>Mode</th>
          <th>Model</th>
          <th>Description</th>
          <th>Default</th>
          {#if showSpend}<th class="whitespace-nowrap" title="Console assistant and console chat usage in the last 30 days">Spend, 30 days</th>{/if}
          <th>Status</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>
        {#if loading}
          <LoadingSkeleton colspan={columnCount} columns={columnCount} />
        {:else if loadError}
          <tr>
            <td colspan={columnCount} class="px-5 py-12 text-center text-sm text-[var(--ellmgate-text-secondary)]">
              <p>{loadError}</p>
              <button type="button" class="btn-ghost mt-3" onclick={() => { void loadPersonas() }}>
                Retry
              </button>
            </td>
          </tr>
        {:else if personas.length === 0}
          <EmptyState icon={Drama} colspan={columnCount} title="No personas configured" message="Add a persona to define AI agent behaviors for your organization." />
        {:else}
          {#each personas as persona (persona.id)}
            <tr class="cursor-pointer transition-colors hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)]" onclick={() => goto(editHref(persona))}>
              <td>
                <div class="flex flex-wrap items-center gap-2">
                  {#if persona.color}
                    <span class="inline-block h-3 w-3 rounded-full flex-shrink-0" style="background-color: {persona.color}"></span>
                  {/if}
                  <a href={editHref(persona)} onclick={(event) => event.stopPropagation()} class="font-medium text-[var(--ellmgate-text)] hover:underline">{persona.name}</a>
                  {#if persona.hidden}
                    <span class="text-[10px] text-[var(--ellmgate-text-secondary)]">(hidden)</span>
                  {/if}
                  {#if BuiltInAgents.hasRow(persona.name)}
                    <span class="badge badge-blue whitespace-nowrap">Built-in</span>
                  {:else if persona.formerBuiltIn}
                    <span class="badge badge-gray whitespace-nowrap" title="Used to be set up by the console; now a built-in agent. This kept copy counts as a custom persona.">Former built-in</span>
                  {/if}
                </div>
              </td>
              <td>
                <span class="badge {persona.mode === 'primary' ? 'badge-blue' : persona.mode === 'subagent' ? 'badge-purple' : 'badge-gray'}">
                  {modeLabels[persona.mode] ?? persona.mode}
                </span>
              </td>
              <td>
                {#if persona.modelStrategy === "fixed"}
                  <span class="badge badge-amber" title={modelKey(persona.model)}>Fixed</span>
                  {#if persona.model}
                    <span class="text-xs text-[var(--ellmgate-text-secondary)] ml-1 font-mono">{modelKey(persona.model)}</span>
                  {/if}
                {:else if persona.modelStrategy === "routed"}
                  <span class="badge badge-purple" title="Routes to different models by message context">Routed</span>
                  <span class="text-xs text-[var(--ellmgate-text-secondary)] ml-1">{persona.routingRules?.length ?? 0} rule{(persona.routingRules?.length ?? 0) === 1 ? "" : "s"}</span>
                {:else if persona.modelStrategy === "user_choice"}
                  <span class="badge badge-blue">User Choice</span>
                {:else}
                  <span class="badge badge-gray">Inherit</span>
                {/if}
              </td>
              <td class="text-sm text-[var(--ellmgate-text-secondary)] max-w-xs truncate">{persona.description ?? "—"}</td>
              <td>
                {#if persona.mode === "subagent"}
                  <span class="text-[var(--ellmgate-text-secondary)]">—</span>
                {:else}
                  <div class="flex flex-col items-start gap-1">
                    {#if defaultPersonaName === persona.name}
                      <span class="badge badge-green">Default</span>
                    {:else if persona.enabled}
                      <button class="btn-ghost" onclick={(e) => { e.stopPropagation(); setAsDefault(persona.name) }}>Set Default</button>
                    {/if}
                    {#if consoleAssistantPersonaName === persona.name}
                      <a href="/console-assistant" class="badge badge-purple hover:opacity-90" onclick={(e) => e.stopPropagation()}>Console Assistant</a>
                    {/if}
                  </div>
                {/if}
              </td>
              {#if showSpend}
                {@const spend = PersonaActivityView.spend(data.spend?.[persona.name])}
                <td class="whitespace-nowrap" data-testid="persona-spend">
                  {#if spend}
                    <span class="block font-mono text-sm tabular-nums">{spend.cost}</span>
                    <span class="block text-xs text-[var(--ellmgate-text-secondary)]">{spend.requests}</span>
                  {:else}
                    <span class="text-[var(--ellmgate-text-secondary)]">—</span>
                  {/if}
                </td>
              {/if}
              <td>
                <button
                  class="badge cursor-pointer {persona.enabled ? 'badge-green' : 'badge-gray'}"
                  onclick={(e) => { e.stopPropagation(); handleToggle(persona) }}
                  title="Click to toggle"
                >
                  {persona.enabled ? "Enabled" : "Disabled"}
                </button>
                {#if editionLimit?.limit != null && pausedPersonaIds.has(persona.id)}<div class="mt-2"><PausedBadge resource="customPersonas" limit={editionLimit.limit} /></div>{/if}
              </td>
              <td>
                {#if BuiltInAgents.hasRow(persona.name)}
                  <span class="text-xs text-[var(--ellmgate-text-secondary)]" title="Built-in agents cannot be deleted. Switch them off under Built-in agents instead.">Switch off instead</span>
                {:else}
                  <button class="btn-ghost-destructive" onclick={(e) => { e.stopPropagation(); personaPendingDelete = persona; confirmDeleteOpen = true }}>Delete</button>
                {/if}
              </td>
            </tr>
          {/each}
        {/if}
      </tbody>
    </table>
    </div>
  </div>

  <BuiltInAgentsCard {personas} availability={data.availability} canSwitch={data.canSwitch} bind:disabledNativeAgents />

  <AgentDefaultsCard
    {personas}
    {defaultPersonaName}
    {consoleAssistantPersonaName}
    {disabledNativeAgents}
    bind:defaultAgents
  />

  <ImprovementTargetingCard stored={data.improvementPolicy} {agentNames} targets={data.audience} canManage={data.canManage} />
</div>

<PersonasHelp bind:open={showHelp} />

<ConfirmDialog
  bind:open={confirmDeleteOpen}
  title="Delete persona"
  message={`Permanently delete "${personaPendingDelete?.name ?? "this persona"}"? It is removed from all connected clients on their next config sync. This cannot be undone.`}
  confirmLabel="Delete"
  onconfirm={handleDelete}
  oncancel={() => { personaPendingDelete = null }}
/>
