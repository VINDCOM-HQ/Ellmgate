<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { onMount } from "svelte"
  import { beforeNavigate, goto } from "$app/navigation"
  import { page } from "$app/state"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import CommandArgumentsPreview from "#lib/components/commands/CommandArgumentsPreview.svelte"

  interface Command {
    id: string
    name: string
    template: string
    description: string | null
    agent: string | null
    model: string | null
    subtask: boolean | null
  }

  interface CommandForm {
    name: string
    template: string
    description: string
    agent: string
    model: string
    subtask: boolean
  }

  interface PersonaEntry {
    name: string
    enabled: boolean
  }

  interface ModelEntry {
    providerId: string
    modelId: string
  }

  let availablePersonas: PersonaEntry[] = $state([])
  let availableModels: ModelEntry[] = $state([])
  let loading = $state(true)
  let saving = $state(false)
  let editingId: string | null = $state(null)
  let form: CommandForm = $state({
    name: "",
    template: "",
    description: "",
    agent: "",
    model: "",
    subtask: false,
  })

  function startEdit(c: Command) {
    editingId = c.id
    form = {
      name: c.name,
      template: c.template,
      description: c.description ?? "",
      agent: c.agent ?? "",
      model: c.model ?? "",
      subtask: c.subtask ?? false,
    }
  }

  async function handleSave() {
    if (saving) return
    formError = ""
    saving = true
    try {
      const payload: Record<string, unknown> = {
        name: form.name,
        template: form.template,
      }
      payload.description = form.description.trim()
      payload.agent = form.agent.trim()
      payload.model = form.model.trim()
      payload.subtask = form.subtask

      const url = editingId ? `/api/v1/commands/${editingId}` : "/api/v1/commands"
      const method = editingId ? "PATCH" : "POST"

      const response = await consoleFetch(url, {
        method,
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      })

      if (!response.ok) {
        const err = await response.json().catch(() => ({ error: "Save failed" }))
        formError = errorMessageOf(err, "Save failed")
        return
      }

      addToast(editingId ? "Command updated." : "Command created.")
      baseline = snapshot
      await goto("/commands")
    } catch {
      formError = "Failed to save command. Your changes have been kept."
    } finally {
      saving = false
    }
  }


  let { resourceId = null }: { resourceId?: string | null } = $props()
  let formError = $state("")
  let loadError = $state("")
  let baseline = $state("")
  const snapshot = $derived(JSON.stringify(form))
  const dirty = $derived(!loading && !loadError && snapshot !== baseline)
  beforeNavigate((navigation) => {
    if (navigation.to?.url.pathname === page.url.pathname && navigation.to.url.search === page.url.search && !navigation.willUnload) return
    if (!dirty) return
    if (navigation.type === "leave" || !window.confirm("Discard unsaved command settings?")) navigation.cancel()
  })
  async function loadData() {
    loading = true
    loadError = ""
    try {
      if (resourceId) {
        const response = await consoleFetch(`/api/v1/commands/${encodeURIComponent(resourceId)}`)
        if (!response.ok) throw new Error("load")
        startEdit((await response.json()).data)
      }
      const [personasResponse, modelsResponse] = await Promise.all([consoleFetch("/api/v1/personas"), consoleFetch("/api/v1/models")])
      if (!personasResponse.ok || !modelsResponse.ok) throw new Error("load")
      availablePersonas = ((await personasResponse.json()).data ?? []).filter((persona: PersonaEntry) => persona.enabled)
      availableModels = ((await modelsResponse.json()).data ?? []).filter((model: { enabled: boolean }) => model.enabled)
      if (form.agent && !availablePersonas.some((persona) => persona.name === form.agent)) availablePersonas.push({ name: form.agent, enabled: false })
      baseline = snapshot
    } catch {
      loadError = "Command settings could not be loaded. Retry before making changes."
    } finally {
      loading = false
    }
  }
  onMount(loadData)
  let section = $state("details")
  const sections = [{ id: "details", label: "Details" }, { id: "content", label: "Template & arguments" }, { id: "behavior", label: "Agent & execution" }]
</script>
<svelte:head><title>{resourceId ? "Edit command" : "Create command"} - {page.data.branding?.appName ?? "Admin Console"}</title></svelte:head>
<div class="mx-auto w-full max-w-6xl space-y-8 pb-6">
  <header class="space-y-3">
    <nav aria-label="Breadcrumb" class="flex flex-wrap items-center gap-2 text-sm text-[var(--muted-foreground)]"><a href="/commands" class="underline underline-offset-4">Back</a><span aria-hidden="true">/</span><span aria-current="page">{resourceId ? "Edit command" : "Create command"}</span></nav>
    <h1 class="text-2xl font-semibold">{resourceId ? "Edit command" : "Create command"}</h1>
    <p class="text-sm text-[var(--muted-foreground)]">Define the command template, preview arguments and configure execution.</p>
    {#if dirty}<p role="status" class="text-sm text-[var(--muted-foreground)]">Unsaved changes</p>{/if}
  </header>
  {#if loading}<p role="status">Loading settings…</p>
  {:else if loadError}<div role="alert" class="card space-y-4 p-6"><p>{loadError}</p><button class="btn-secondary" onclick={loadData}>Retry</button><a href="/commands" class="btn-ghost">Back</a></div>
  {:else}
    <div class="grid items-start gap-8 lg:grid-cols-[14rem_minmax(0,1fr)]">
      <nav aria-label="Command configuration sections" class="flex flex-wrap gap-2 lg:sticky lg:top-0 lg:flex-col">
        {#each sections as item}<button type="button" class="rounded-lg border px-4 py-3 text-left text-sm font-medium {section === item.id ? 'border-[var(--primary)] bg-[var(--muted)] text-[var(--primary)]' : 'border-transparent hover:bg-[var(--muted)]'}" aria-pressed={section === item.id} onclick={() => { section = item.id }}>{item.label}</button>{/each}
      </nav>
      <fieldset disabled={saving} class="min-w-0 space-y-6">
        <h2 class="text-xl font-semibold">{sections.find((item) => item.id === section)?.label}</h2>
    <div class="space-y-5" hidden={section !== "details"}>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label for="cmd-name" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Name</label>
          <input id="cmd-name" type="text" value={form.name} placeholder="e.g. review, deploy, test" class="input-field" oninput={(e) => { form = { ...form, name: e.currentTarget.value } }} />
          <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Slash command name (used as /name).</p>
        </div>
        <div>
          <label for="cmd-description" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Description (optional)</label>
          <input id="cmd-description" type="text" value={form.description} placeholder="Brief description of what this command does" class="input-field" oninput={(e) => { form = { ...form, description: e.currentTarget.value } }} />
        </div>
      </div>
    </div>
    <div class="space-y-5" hidden={section !== "content"}>
      <div>
        <label for="cmd-template" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Template</label>
        <textarea id="cmd-template" value={form.template} placeholder="Review $ARGUMENTS for bugs and security issues.&#10;Use $ARGUMENTS for everything typed after the name, or $1, $2 for single words." rows="16" class="input-field font-mono text-sm" oninput={(e) => { form = { ...form, template: e.currentTarget.value } }}></textarea>
        <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">The prompt sent when someone runs the command. Use $ARGUMENTS for everything typed after the name, or $1, $2 and so on for single words.</p>
      </div>
      <CommandArgumentsPreview name={form.name} template={form.template} />
    </div>
    <div class="space-y-5" hidden={section !== "behavior"}>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label for="cmd-agent" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Agent (optional)</label>
          {#if availablePersonas.length > 0}
            <select
              id="cmd-agent"
              class="select-field"
              value={form.agent}
              onchange={(e) => { form = { ...form, agent: e.currentTarget.value } }}
            >
              <option value="">No override — use session default</option>
              {#each availablePersonas as p}
                <option value={p.name}>{p.name}</option>
              {/each}
            </select>
          {:else}
            <input id="cmd-agent" type="text" value={form.agent} placeholder="e.g. code-reviewer" class="input-field" oninput={(e) => { form = { ...form, agent: e.currentTarget.value } }} />
          {/if}
          <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Persona/agent to use when running this command.</p>
        </div>
        <div>
          <label for="cmd-model" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Model (optional)</label>
          {#if availableModels.length > 0}
            <select
              id="cmd-model"
              class="select-field"
              value={form.model}
              onchange={(e) => { form = { ...form, model: e.currentTarget.value } }}
            >
              <option value="">No override — use session default</option>
              {#if form.model && !availableModels.some((model) => `${model.providerId}/${model.modelId}` === form.model)}<option value={form.model}>{form.model} (unavailable)</option>{/if}
              {#each availableModels as m}
                <option value="{m.providerId}/{m.modelId}">{m.providerId}/{m.modelId}</option>
              {/each}
            </select>
          {:else}
            <input type="text" id="cmd-model" value={form.model} placeholder="provider/model" class="input-field" oninput={(e) => { form = { ...form, model: e.currentTarget.value } }} />
          {/if}
          <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Override model for this command.</p>
        </div>
      </div>
      <div class="flex items-center gap-2">
        <input type="checkbox" checked={form.subtask} id="cmd-subtask" onchange={() => { form = { ...form, subtask: !form.subtask } }} />
        <label for="cmd-subtask" class="text-sm text-[var(--ellmgate-text)]">Run as subtask</label>
        <span class="text-xs text-[var(--ellmgate-text-secondary)]">(executes in a separate context)</span>
      </div>
    </div>
      </fieldset>
    </div>
    <div class="mt-6 flex flex-wrap items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
      {#if formError}<p role="alert" class="w-full text-sm text-[var(--destructive)]">{formError}</p>{/if}
      <button class="btn-primary" onclick={handleSave} disabled={saving || !form.name || !form.template.trim()}>
        {saving ? "Saving..." : editingId ? "Save changes" : "Create command"}
      </button>
      <button class="btn-ghost" onclick={() => goto("/commands") } disabled={saving}>Cancel</button>
    </div>
  {/if}
</div>
