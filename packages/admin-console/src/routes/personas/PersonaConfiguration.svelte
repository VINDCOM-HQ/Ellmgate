<script lang="ts">
  import { onMount } from "svelte"
  import { beforeNavigate, goto } from "$app/navigation"
  import { page } from "$app/state"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { notifyGettingStartedChanged } from "#lib/getting-started/events.ts"
  import { TOOL_ACCESS_CATEGORIES, nestedPermissionToRules, rulesToNestedPermission } from "#lib/permission-rules.ts"
  import PersonaEditorFields from "./PersonaEditorFields.svelte"
  import PersonaStatusNotices from "./PersonaStatusNotices.svelte"
  import { modelKey, modelRef, personaColorPayload, type ModelEntry, type PersonaForm, type StoredRoutingRule } from "./persona-form"
  import { harnessForm, harnessFromForm, type HarnessIssue } from "./harness/harness-form"
  import { harnessLockedReason, harnessPayload } from "./persona-save"
  import { availabilityForm, availabilityValue, EMPTY_TARGETS } from "#lib/personas/availability-form.ts"
  import type { PersonaEditorOptions } from "#lib/personas/editor-options.ts"
  import { BuiltInAgents } from "#lib/built-in-agents.ts"
  import type { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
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
    harness: AgentHarness.Definition | null
    availability?: AgentHarness.Availability
    formerBuiltIn: boolean
    enabled: boolean
  }

  let form: PersonaForm = $state({
    name: "",
    description: "",
    specialty: "",
    mode: "subagent",
    prompt: "",
    color: "",
    hidden: false,
    modelStrategy: "inherit",
    model: "",
    routingRules: [],
    permissionRules: [],
    enabled: true,
  })

  const NO_OPTIONS: PersonaEditorOptions = { audience: EMPTY_TARGETS, knownTools: [], skills: [], agentNames: [], builtInHarnesses: [] }
  let { personaId = null, enterpriseToolCategories = [], options = NO_OPTIONS }: { personaId?: string | null; enterpriseToolCategories?: { id: string; label: string; description: string }[]; options?: PersonaEditorOptions } = $props()
  const toolAccessCategories = $derived([...TOOL_ACCESS_CATEGORIES, ...enterpriseToolCategories])
  let editingId = $state<string | null>(null)
  let availableModels = $state<ModelEntry[]>([])
  let selectedTools = $state(new Set<string>())
  let loading = $state(true)
  let saving = $state(false)
  let loadError = $state("")
  let formError = $state("")
  let harness = $state(harnessForm(null))
  let availability = $state(availabilityForm(undefined))
  let storedHarness = $state<AgentHarness.Definition | null>(null)
  let storedName = $state("")
  let formerBuiltIn = $state(false)
  let harnessIssues = $state<readonly HarnessIssue[]>([])
  const lockedReason = $derived(harnessLockedReason(storedName, editingId !== null))
  let baseline = $state("")
  const snapshot = $derived(JSON.stringify({ form, harness, availability }))
  const dirty = $derived(!loading && !loadError && (baseline !== snapshot || selectedTools.size > 0))
  beforeNavigate((navigation) => {
    if (navigation.to?.url.pathname === page.url.pathname && navigation.to.url.search === page.url.search && !navigation.willUnload) return
    if (!dirty) return
    if (navigation.type === "leave" || !window.confirm("Discard unsaved persona settings?")) navigation.cancel()
  })
  function showError(message: string, _kind?: string) {
    formError = message
  }
  async function loadData() {
    loading = true
    loadError = ""
    try {
      const [modelsResponse, personaResponse] = await Promise.all([
        consoleFetch("/api/v1/models"),
        personaId ? consoleFetch(`/api/v1/personas/${encodeURIComponent(personaId)}`) : Promise.resolve(null),
      ])
      if (!modelsResponse.ok || (personaResponse && !personaResponse.ok)) throw new Error("load")
      availableModels = ((await modelsResponse.json()).data ?? [])
        .filter((model: { enabled: boolean }) => model.enabled)
        .map((model: ModelEntry) => ({ providerId: model.providerId, modelId: model.modelId }))
      if (personaResponse) startEdit((await personaResponse.json()).data)
      const storedModels = [modelRef(form.model), ...form.routingRules.map((rule) => modelRef(rule.model))]
      for (const model of storedModels) {
        if (model && !availableModels.some((entry) => modelKey(entry) === modelKey(model))) availableModels.push(model)
      }
      baseline = snapshot
    } catch {
      loadError = "Persona settings could not be loaded. Retry before making changes."
    } finally {
      loading = false
    }
  }
  onMount(loadData)
  function startEdit(persona: Persona) {
    if (BuiltInAgents.hasRow(persona.name)) {
      void goto(`/personas/built-in/${encodeURIComponent(persona.name)}`, { replace: true })
      return
    }
    editingId = persona.id
    storedName = persona.name
    storedHarness = persona.harness ?? null
    formerBuiltIn = persona.formerBuiltIn === true
    harness = harnessForm(persona.harness)
    availability = availabilityForm(persona.availability)
    form = {
      name: persona.name,
      description: persona.description ?? "",
      specialty: persona.specialty ?? "",
      mode: persona.mode,
      prompt: persona.prompt,
      color: persona.color ?? "",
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
    if (saving) return
    formError = ""
    saving = true

    if (!/^[a-z0-9][a-z0-9-]*$/.test(form.name)) {
      showError("Name must start with a lowercase letter or digit and contain only lowercase letters, digits, and hyphens.", "error")
      saving = false
      return
    }

    const incompleteRule = form.permissionRules.find((r) => !r.permission.trim() || !r.pattern.trim())
    if (incompleteRule) {
      showError("Every permission rule needs a tool/permission name and a pattern.", "error")
      saving = false
      return
    }
    const permission = rulesToNestedPermission(form.permissionRules)
    const builtHarness = harnessFromForm(harness, storedHarness)
    harnessIssues = builtHarness.ok || lockedReason ? [] : builtHarness.issues
    if (!builtHarness.ok && !lockedReason) {
      showError("Check the harness settings: some values are outside what the engine accepts.", "error")
      saving = false
      return
    }

    try {
      const url = editingId ? `/api/v1/personas/${editingId}` : "/api/v1/personas"
      const method = editingId ? "PATCH" : "POST"

      if (form.modelStrategy === "fixed" && !modelRef(form.model)) {
        showError("Model is required when strategy is 'Fixed'.", "error")
        saving = false
        return
      }
      if (form.modelStrategy === "routed" && form.routingRules.length === 0) {
        showError("At least one routing rule is required when strategy is 'Routed'.", "error")
        saving = false
        return
      }
      if (form.modelStrategy === "routed") {
        for (const rule of form.routingRules) {
          if (!modelRef(rule.model)) {
            showError(`Model is required for routing rule "${rule.label || "(unlabeled)"}".`, "error")
            saving = false
            return
          }
          if (rule.conditions.length === 0) {
            showError(`At least one condition is required for routing rule "${rule.label || "(unlabeled)"}".`, "error")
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
      const color = personaColorPayload(form.color, Boolean(editingId))
      const payload = {
        ...body,
        ...(color !== undefined ? { color } : {}),
        ...harnessPayload({
          editing: Boolean(editingId),
          harnessLocked: lockedReason !== null,
          harness: builtHarness.ok ? builtHarness.harness : null,
          availability: availabilityValue(availability),
        }),
      }

      const response = await consoleFetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })

      if (!response.ok) {
        const err = await response.json().catch(() => ({ error: "Save failed" }))
        showError(errorMessageOf(err, "Save failed"), "error")
        return
      }

      const msg = editingId ? "Persona updated." : "Persona created."
      notifyGettingStartedChanged({ source: "task" })
      baseline = snapshot
      addToast(msg)
      await goto("/personas")
    } catch {
      showError("Failed to save persona.", "error")
    } finally {
      saving = false
    }
  }

</script>

<svelte:head><title>{personaId ? "Edit persona" : "Create persona"} - {page.data.branding?.appName ?? "Admin Console"}</title></svelte:head>
<div class="mx-auto w-full max-w-6xl space-y-8 pb-6">
  <header class="space-y-3">
    <nav aria-label="Breadcrumb" class="flex flex-wrap items-center gap-2 text-sm text-[var(--muted-foreground)]"><a href="/personas" class="underline underline-offset-4">Back</a><span aria-hidden="true">/</span><span aria-current="page">{personaId ? "Edit persona" : "Create persona"}</span></nav>
    <h1 class="text-2xl font-semibold">{personaId ? "Edit persona" : "Create persona"}</h1>
    <p class="text-sm text-[var(--muted-foreground)]">Configure identity, model routing, instructions and tool permissions.</p>
    {#if dirty}<p role="status" class="text-sm text-[var(--muted-foreground)]">Unsaved changes</p>{/if}
  </header>
  {#if loading}<p role="status">Loading persona settings…</p>
  {:else if loadError}<div role="alert" class="card space-y-4 p-6"><p>{loadError}</p><button class="btn-secondary" onclick={loadData}>Retry</button><a href="/personas" class="btn-ghost">Back</a></div>
  {:else}
    <PersonaStatusNotices {editingId} name={storedName} {formerBuiltIn} {dirty} onchanged={loadData} />
    <form onsubmit={(event) => { event.preventDefault(); void handleSave() }}>
      <fieldset disabled={saving} class="min-w-0">
        <PersonaEditorFields bind:form bind:selectedTools bind:harness bind:availability {editingId} {availableModels} {toolAccessCategories} {options} {harnessIssues} harnessLockedReason={lockedReason} />
      </fieldset>
      <div class="mt-6 flex flex-wrap items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
        {#if formError}<p role="alert" class="w-full text-sm text-[var(--destructive)]">{formError}</p>{/if}
        {#if selectedTools.size > 0}<p class="w-full text-sm text-[var(--muted-foreground)]">Add the selected tool rules or clear the selection before saving.</p>{/if}
        <button type="submit" class="btn-primary" disabled={saving || !form.name || !form.prompt || selectedTools.size > 0}>{saving ? "Saving…" : personaId ? "Save changes" : "Create persona"}</button>
        <button type="button" class="btn-ghost" disabled={saving} onclick={() => goto("/personas")}>Cancel</button>
      </div>
    </form>
  {/if}
</div>
