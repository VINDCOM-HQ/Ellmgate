<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import LoadingSkeleton from "#lib/components/LoadingSkeleton.svelte"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { notifyGettingStartedChanged } from "#lib/getting-started/events.ts"
  import Sheet from "#lib/components/Sheet.svelte"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import { CircleHelp, Drama, Plus } from "@lucide/svelte"
  import EmptyState from "#lib/components/EmptyState.svelte"
  import { TOOL_ACCESS_CATEGORIES, nestedPermissionToRules, rulesToNestedPermission } from "#lib/permission-rules.ts"
  import type { AppDefaultAgents } from "@vindcom/platform-core/schemas/app-default-agents"
  import AgentDefaultsCard from "./AgentDefaultsCard.svelte"
  import PersonaEditorFields from "./PersonaEditorFields.svelte"
  import PersonasHelp from "./PersonasHelp.svelte"
  import { modelKey, modelRef, type ModelEntry, type PersonaForm, type StoredRoutingRule } from "./persona-form"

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
    }
  } = $props()

  const toolAccessCategories = $derived([...TOOL_ACCESS_CATEGORIES, ...(data.enterpriseToolCategories ?? [])])

  let personas = $state<Persona[]>([])
  let availableModels: ModelEntry[] = $state([])
  let defaultPersonaName = $state<string | null>(null)
  let consoleAssistantPersonaName = $state<string | null>(null)
  let disabledNativeAgents = $state<string[]>([])
  let defaultAgents = $state<AppDefaultAgents.Settings>({})
  let loading = $state(false)
  let loadError = $state<string | null>(null)
  let saving = $state(false)
  let sheetOpen = $state(false)
  let editingId: string | null = $state(null)
  let confirmDeleteOpen = $state(false)
  let personaPendingDelete: Persona | null = $state(null)
  let showHelp = $state(false)
  let selectedTools: Set<string> = $state(new Set())

  let form: PersonaForm = $state({
    name: "",
    description: "",
    specialty: "",
    mode: "subagent",
    prompt: "",
    color: "#3498DB",
    hidden: false,
    modelStrategy: "inherit",
    model: "",
    routingRules: [],
    permissionRules: [],
    enabled: true,
  })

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

  async function loadModels() {
    try {
      const response = await consoleFetch("/api/v1/models")
      if (response.ok) {
        const data = await response.json()
        availableModels = (data.data ?? [])
          .filter((m: Record<string, unknown>) => m.enabled)
          .map((m: Record<string, unknown>) => ({ providerId: m.providerId as string, modelId: m.modelId as string }))
      }
    } catch {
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
    await loadModels()
  })

  $effect(() => {
    personas = [...data.personas]
    defaultPersonaName = data.defaultPersonaName
    consoleAssistantPersonaName = data.consoleAssistantPersonaName
    disabledNativeAgents = data.disabledNativeAgents ?? []
    defaultAgents = data.defaultAgents ?? {}
    loadError = null
  })

  function resetForm() {
    form = {
      name: "",
      description: "",
      specialty: "",
      mode: "subagent",
      prompt: "",
      color: "#3498DB",
      hidden: false,
      modelStrategy: "inherit",
      model: "",
      routingRules: [],
      permissionRules: [],
      enabled: true,
    }
    sheetOpen = false
    editingId = null
    selectedTools = new Set()
  }

  function startEdit(persona: Persona) {
    editingId = persona.id
    sheetOpen = true
    form = {
      name: persona.name,
      description: persona.description ?? "",
      specialty: persona.specialty ?? "",
      mode: persona.mode,
      prompt: persona.prompt,
      color: persona.color ?? "#3498DB",
      hidden: persona.hidden,
      modelStrategy: persona.modelStrategy ?? "inherit",
      model: modelKey(persona.model),
      routingRules: (persona.routingRules ?? []).map((r) => ({
        ...r,
        model: modelKey(r.model),
        label: r.label ?? "",
        conditions: r.conditions.map((c) => ({ ...c })),
      })),
      permissionRules: nestedPermissionToRules(persona.permission),
      enabled: persona.enabled,
    }
    selectedTools = new Set()
  }

  async function handleSave() {
    saving = true

    if (!/^[a-z0-9][a-z0-9-]*$/.test(form.name)) {
      addToast("Name must start with a lowercase letter or digit and contain only lowercase letters, digits, and hyphens.", "error")
      saving = false
      return
    }

    const incompleteRule = form.permissionRules.find((r) => !r.permission.trim() || !r.pattern.trim())
    if (incompleteRule) {
      addToast("Every permission rule needs a tool/permission name and a pattern.", "error")
      saving = false
      return
    }
    const permission = rulesToNestedPermission(form.permissionRules)

    try {
      const url = editingId ? `/api/v1/personas/${editingId}` : "/api/v1/personas"
      const method = editingId ? "PATCH" : "POST"

      if (form.modelStrategy === "fixed" && !modelRef(form.model)) {
        addToast("Model is required when strategy is 'Fixed'.", "error")
        saving = false
        return
      }
      if (form.modelStrategy === "routed" && form.routingRules.length === 0) {
        addToast("At least one routing rule is required when strategy is 'Routed'.", "error")
        saving = false
        return
      }
      if (form.modelStrategy === "routed") {
        for (const rule of form.routingRules) {
          if (!modelRef(rule.model)) {
            addToast(`Model is required for routing rule "${rule.label || "(unlabeled)"}".`, "error")
            saving = false
            return
          }
          if (rule.conditions.length === 0) {
            addToast(`At least one condition is required for routing rule "${rule.label || "(unlabeled)"}".`, "error")
            saving = false
            return
          }
        }
      }

      const body: Record<string, unknown> = {
        name: form.name,
        description: form.description || undefined,
        specialty: form.specialty || undefined,
        mode: form.mode,
        prompt: form.prompt,
        hidden: form.hidden,
        modelStrategy: form.modelStrategy,
        model: form.modelStrategy === "fixed" ? modelRef(form.model) : null,
        routingRules: form.modelStrategy === "routed"
          ? form.routingRules.map((r) => ({
              conditions: r.conditions,
              model: modelRef(r.model),
              priority: r.priority,
              label: r.label || undefined,
            }))
          : undefined,
        permission,
        enabled: form.enabled,
      }
      if (form.color && /^#[0-9a-fA-F]{6}$/.test(form.color)) {
        body.color = form.color
      }

      const response = await consoleFetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })

      if (!response.ok) {
        const err = await response.json().catch(() => ({ error: "Save failed" }))
        addToast(errorMessageOf(err, "Save failed"), "error")
        return
      }

      const msg = editingId ? "Persona updated." : "Persona created."
      notifyGettingStartedChanged({ source: "task" })
      resetForm()
      loading = true
      await loadPersonas()
      addToast(msg)
    } catch {
      addToast("Failed to save persona.", "error")
    } finally {
      saving = false
    }
  }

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
      <button class="btn-primary flex items-center gap-2 order-[900]" onclick={() => { resetForm(); sheetOpen = true }}><Plus class="h-4 w-4" /> Add Persona</button>
    </div>
  </div>

  <AgentDefaultsCard
    {personas}
    {defaultPersonaName}
    {consoleAssistantPersonaName}
    bind:disabledNativeAgents
    bind:defaultAgents
  />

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
          <th>Status</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>
        {#if loading}
          <LoadingSkeleton colspan={7} columns={7} />
        {:else if loadError}
          <tr>
            <td colspan="7" class="px-5 py-12 text-center text-sm text-[var(--ellmgate-text-secondary)]">
              <p>{loadError}</p>
              <button type="button" class="btn-ghost mt-3" onclick={() => { void loadPersonas() }}>
                Retry
              </button>
            </td>
          </tr>
        {:else if personas.length === 0}
          <EmptyState icon={Drama} colspan={7} title="No personas configured" message="Add a persona to define AI agent behaviors for your organization." />
        {:else}
          {#each personas as persona (persona.id)}
            <tr class="cursor-pointer transition-colors hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)]" onclick={() => startEdit(persona)}>
              <td>
                <div class="flex items-center gap-2">
                  {#if persona.color}
                    <span class="inline-block h-3 w-3 rounded-full flex-shrink-0" style="background-color: {persona.color}"></span>
                  {/if}
                  <span class="font-medium text-[var(--ellmgate-text)]">{persona.name}</span>
                  {#if persona.hidden}
                    <span class="text-[10px] text-slate-400">(hidden)</span>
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
                    <span class="text-xs text-slate-400 ml-1 font-mono">{modelKey(persona.model)}</span>
                  {/if}
                {:else if persona.modelStrategy === "routed"}
                  <span class="badge badge-purple" title="Routes to different models by message context">Routed</span>
                  <span class="text-xs text-slate-400 ml-1">{persona.routingRules?.length ?? 0} rule{(persona.routingRules?.length ?? 0) === 1 ? "" : "s"}</span>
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
              <td>
                <button
                  class="badge cursor-pointer {persona.enabled ? 'badge-green' : 'badge-gray'}"
                  onclick={(e) => { e.stopPropagation(); handleToggle(persona) }}
                  title="Click to toggle"
                >
                  {persona.enabled ? "Enabled" : "Disabled"}
                </button>
              </td>
              <td>
                <button class="btn-ghost-destructive" onclick={(e) => { e.stopPropagation(); personaPendingDelete = persona; confirmDeleteOpen = true }}>Delete</button>
              </td>
            </tr>
          {/each}
        {/if}
      </tbody>
    </table>
    </div>
  </div>
</div>

<Sheet bind:open={sheetOpen} title={editingId ? "Edit Persona" : "Add Persona"} width="xl">
  {#snippet content()}
    <PersonaEditorFields
      bind:form
      bind:selectedTools
      {editingId}
      {availableModels}
      {toolAccessCategories}
    />
  {/snippet}
  {#snippet footer()}
    <div class="flex items-center gap-3 px-6 py-4">
      <button class="btn-primary" onclick={handleSave} disabled={saving || !form.name || !form.prompt}>
        {saving ? "Saving..." : editingId ? "Update Persona" : "Create Persona"}
      </button>
      <button class="btn-ghost" onclick={resetForm}>Cancel</button>
    </div>
  {/snippet}
</Sheet>
<PersonasHelp bind:open={showHelp} />

<ConfirmDialog
  bind:open={confirmDeleteOpen}
  title="Delete persona"
  message={`Permanently delete "${personaPendingDelete?.name ?? "this persona"}"? It is removed from all connected clients on their next config sync. This cannot be undone.`}
  confirmLabel="Delete"
  onconfirm={handleDelete}
  oncancel={() => { personaPendingDelete = null }}
/>
