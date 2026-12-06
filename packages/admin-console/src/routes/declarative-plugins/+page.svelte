<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import LoadingSkeleton from "#lib/components/LoadingSkeleton.svelte"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { parse as parseYaml } from "yaml"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { CircleHelp, X, Plus, Trash2 } from "@lucide/svelte"
  import Sheet from "#lib/components/Sheet.svelte"
  import { importOpenApi } from "@vindcom/platform-core/plugins/declarative/index"

  interface DeclarativePlugin {
    id: string
    name: string
    description: string
    manifest: Record<string, unknown>
    allowedHosts: string[]
    secrets: Record<string, string>
    enabled: boolean
  }

  interface SecretRow {
    key: string
    value: string
  }

  const NAME_REGEX = /^[a-z0-9][a-z0-9-]*$/

  const MANIFEST_TEMPLATE = `apiVersion: ellmgate.plugin/v1
name: example-weather
description: Look up the current weather for a city
allowedHosts:
  - api.example.com
tools:
  - name: current_weather
    description: Current weather for a city
    input:
      city:
        type: string
        description: City name
        required: true
    request:
      method: GET
      url: https://api.example.com/weather?q={{ input.city | urlencode }}
      headers:
        Authorization: Bearer {{ secrets.api_key }}
    response:
      whenOk: "{{ response.body.weather }} at {{ response.body.temp_c }}C"
`

  let plugins: DeclarativePlugin[] = $state([])
  let loading = $state(true)
  let saving = $state(false)
  let sheetOpen = $state(false)
  let editingId: string | null = $state(null)
  let existingSecretKeys: string[] = $state([])
  let replaceSecrets = $state(false)
  let deleteConfirmId: string | null = $state(null)
  let showHelp = $state(false)

  let form = $state({
    name: "",
    description: "",
    manifest: MANIFEST_TEMPLATE,
    allowedHosts: "",
    enabled: true,
  })
  let secretRows: SecretRow[] = $state([])

  let manifestError = $state("")

  let importOpen = $state(false)
  let importText = $state("")

  function runOpenApiImport() {
    const trimmed = importText.trim()
    if (!trimmed) {
      addToast("Paste an OpenAPI document first.", "error")
      return
    }
    let doc: unknown
    try {
      doc = parseYaml(trimmed)
    } catch {
      addToast("Import failed: document is not valid YAML or JSON.", "error")
      return
    }
    try {
      const { manifest, warnings } = importOpenApi(doc)
      form = {
        ...form,
        name: typeof manifest.name === "string" ? manifest.name : form.name,
        description: typeof manifest.description === "string" ? manifest.description : form.description,
        manifest: JSON.stringify(manifest, null, 2),
        allowedHosts: Array.isArray(manifest.allowedHosts) ? manifest.allowedHosts.join("\n") : form.allowedHosts,
      }
      manifestError = ""
      importOpen = false
      importText = ""
      if (warnings.length > 0) {
        addToast(`Imported with ${warnings.length} note(s): ${warnings[0]}`, "info")
      } else {
        addToast("Imported manifest from OpenAPI.")
      }
    } catch (e) {
      addToast(`Import failed: ${e instanceof Error ? e.message : "invalid document"}`, "error")
    }
  }

  async function loadPlugins() {
    try {
      const response = await consoleFetch("/api/v1/declarative-plugins")
      if (response.ok) {
        const data = await response.json()
        plugins = data.data ?? []
      }
    } catch {
      addToast("Failed to load plugins.", "error")
    } finally {
      loading = false
    }
  }

  onMount(loadPlugins)

  function resetForm() {
    form = {
      name: "",
      description: "",
      manifest: MANIFEST_TEMPLATE,
      allowedHosts: "",
      enabled: true,
    }
    secretRows = []
    existingSecretKeys = []
    replaceSecrets = false
    manifestError = ""
    importOpen = false
    importText = ""
    sheetOpen = false
    editingId = null
    deleteConfirmId = null
  }

  function startCreate() {
    resetForm()
    sheetOpen = true
  }

  function startEdit(p: DeclarativePlugin) {
    editingId = p.id
    existingSecretKeys = Object.keys(p.secrets ?? {})
    replaceSecrets = false
    secretRows = []
    manifestError = ""
    form = {
      name: p.name,
      description: p.description ?? "",
      manifest: manifestToText(p.manifest),
      allowedHosts: (p.allowedHosts ?? []).join("\n"),
      enabled: p.enabled,
    }
    sheetOpen = true
  }

  function manifestToText(manifest: Record<string, unknown>): string {
    try {
      return JSON.stringify(manifest, null, 2)
    } catch {
      return ""
    }
  }

  function parseManifestText(text: string): Record<string, unknown> | null {
    const trimmed = text.trim()
    if (!trimmed) {
      manifestError = "Manifest is required."
      return null
    }
    try {
      const parsed = parseYaml(trimmed)
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        manifestError = "Manifest must be a YAML or JSON object."
        return null
      }
      manifestError = ""
      return parsed as Record<string, unknown>
    } catch (e) {
      manifestError = e instanceof Error ? e.message : "Manifest is not valid YAML or JSON."
      return null
    }
  }

  function parseAllowedHosts(text: string): string[] {
    return text
      .split(/[\n,]/)
      .map((h) => h.trim())
      .filter((h) => h.length > 0)
  }

  function buildSecrets(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const row of secretRows) {
      const key = row.key.trim()
      if (key.length === 0) continue
      out[key] = row.value
    }
    return out
  }

  function addSecretRow() {
    secretRows = [...secretRows, { key: "", value: "" }]
  }

  function removeSecretRow(index: number) {
    secretRows = secretRows.filter((_, i) => i !== index)
  }

  function isNameValid(name: string): boolean {
    return name.length > 0 && NAME_REGEX.test(name)
  }

  function isFormValid(): boolean {
    return isNameValid(form.name) && form.manifest.trim().length > 0 && manifestError.length === 0
  }

  async function handleSave() {
    const parsedManifest = parseManifestText(form.manifest)
    if (!parsedManifest) return
    if (!isNameValid(form.name)) return
    const manifest = { ...parsedManifest, name: form.name }

    saving = true
    try {
      const allowedHosts = parseAllowedHosts(form.allowedHosts)
      const includeSecrets = !editingId || replaceSecrets

      const payload: Record<string, unknown> = {
        name: form.name,
        description: form.description,
        manifest,
        allowedHosts,
        enabled: form.enabled,
      }
      if (includeSecrets) {
        payload.secrets = buildSecrets()
      }

      const url = editingId ? `/api/v1/declarative-plugins/${editingId}` : "/api/v1/declarative-plugins"
      const method = editingId ? "PATCH" : "POST"
      const response = await consoleFetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })

      if (!response.ok) {
        const err = await response.json().catch(() => ({ error: "Save failed" }))
        addToast(errorMessageOf(err, "Save failed"), "error")
        return
      }

      addToast(editingId ? "Plugin updated." : "Plugin created.")
      resetForm()
      loading = true
      await loadPlugins()
    } catch {
      addToast("Failed to save plugin.", "error")
    } finally {
      saving = false
    }
  }

  async function handleDelete(id: string) {
    if (deleteConfirmId !== id) {
      deleteConfirmId = id
      return
    }
    try {
      const response = await consoleFetch(`/api/v1/declarative-plugins/${id}`, { method: "DELETE" })
      if (response.ok) {
        plugins = plugins.filter((p) => p.id !== id)
        addToast("Plugin deleted.")
        deleteConfirmId = null
      } else {
        addToast("Failed to delete plugin.", "error")
      }
    } catch {
      addToast("Failed to delete plugin.", "error")
    }
  }

  function toolCount(manifest: Record<string, unknown>): number {
    const tools = (manifest as { tools?: unknown }).tools
    return Array.isArray(tools) ? tools.length : 0
  }
</script>

<svelte:head>
  <title>Plugins - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <div class="flex items-center justify-between">
    <div>
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Plugins</h1>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
        Declarative, sandboxed integrations distributed to every client and the gateway. Tools are described in a YAML
        manifest and run inside an egress allowlist with no arbitrary code execution.
      </p>
    </div>
    <div class="flex shrink-0 items-center gap-2">
      <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How declarative plugins work">
        <CircleHelp class="h-4 w-4" />
      </button>
      <button class="btn-primary flex items-center gap-2 order-[900]" onclick={startCreate}><Plus class="h-4 w-4" /> Add Plugin</button>
    </div>
  </div>

  <div class="card overflow-hidden">
    <div class="overflow-x-auto">
      <table class="data-table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Tools</th>
            <th>Allowed Hosts</th>
            <th>Description</th>
            <th>Status</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {#if loading}
            <LoadingSkeleton colspan={6} columns={6} />
          {:else if plugins.length === 0}
            <tr>
              <td colspan="6" class="px-5 py-12 text-center text-sm text-slate-400">
                No managed plugins yet. Add a plugin to distribute it to every client and the gateway.
              </td>
            </tr>
          {:else}
            {#each plugins as p (p.id)}
              <tr onclick={() => startEdit(p)} class="cursor-pointer transition-colors hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)]">
                <td><span class="font-mono text-sm font-medium text-[var(--ellmgate-text)]">{p.name}</span></td>
                <td><span class="badge badge-blue">{toolCount(p.manifest)}</span></td>
                <td class="font-mono text-xs text-[var(--ellmgate-text-secondary)] max-w-[220px] truncate">
                  {(p.allowedHosts ?? []).join(", ") || "-"}
                </td>
                <td class="text-sm text-[var(--ellmgate-text-secondary)]">{p.description || "-"}</td>
                <td>
                  {#if p.enabled}
                    <span class="badge badge-green">Active</span>
                  {:else}
                    <span class="badge badge-red">Disabled</span>
                  {/if}
                </td>
                <td>
                  <button
                    class={deleteConfirmId === p.id ? "btn-destructive" : "btn-ghost-destructive"}
                    onclick={(e) => { e.stopPropagation(); handleDelete(p.id) }}
                  >
                    {deleteConfirmId === p.id ? "Confirm Delete" : "Delete"}
                  </button>
                </td>
              </tr>
            {/each}
          {/if}
        </tbody>
      </table>
    </div>
  </div>
</div>

<Sheet bind:open={sheetOpen} title={editingId ? "Edit Plugin" : "Add Plugin"} width="xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-4">
      <div class="rounded-lg bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 p-4">
        <h3 class="text-sm font-medium text-blue-800 dark:text-blue-300">Declarative manifest</h3>
        <p class="mt-1 text-xs text-blue-700 dark:text-blue-400">
          Each tool declares an input schema, a templated HTTP request, and a response mapping. Requests may only reach
          hosts on the allowlist below. Secrets stay on the server: the gateway fills them in when it runs a tool.
          Clients never receive plugin secrets, so a tool that uses a secret only works where the agent reaches a
          gateway.
        </p>
      </div>

      {#if !editingId}
        <div class="rounded-lg border border-[var(--ellmgate-border)] p-4 space-y-3">
          <div class="flex items-center justify-between">
            <span class="text-sm font-medium text-[var(--ellmgate-text)]">Import from OpenAPI</span>
            <button type="button" class="btn-ghost" onclick={() => (importOpen = !importOpen)}>
              {importOpen ? "Hide" : "Paste a spec"}
            </button>
          </div>
          {#if importOpen}
            <p class="text-xs text-slate-400">
              Paste an OpenAPI 3.x document (YAML or JSON). Each operation becomes a tool; path and query parameters and
              JSON request bodies are mapped into the manifest below. Review before saving.
            </p>
            <textarea
              value={importText}
              rows="8"
              placeholder="openapi: 3.0.0 ..."
              class="input-field font-mono text-xs"
              oninput={(e) => (importText = e.currentTarget.value)}
            ></textarea>
            <button type="button" class="btn-secondary" onclick={runOpenApiImport}>Generate manifest</button>
          {/if}
        </div>
      {/if}

      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label for="dp-name" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Name</label>
          <input
            id="dp-name"
            type="text"
            value={form.name}
            placeholder="e.g. weather, jira-search"
            class="input-field font-mono"
            oninput={(e) => (form = { ...form, name: e.currentTarget.value })}
          />
          <p class="mt-1 text-xs text-slate-400">
            Lowercase identifier (a-z, 0-9, hyphens).
            {#if form.name && !isNameValid(form.name)}
              <span class="text-red-500 font-medium">Invalid: must start with a-z/0-9, hyphens allowed.</span>
            {/if}
          </p>
        </div>
        <div>
          <label for="dp-description" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">
            Description
          </label>
          <input
            id="dp-description"
            type="text"
            value={form.description}
            placeholder="Brief description of the plugin"
            class="input-field"
            oninput={(e) => (form = { ...form, description: e.currentTarget.value })}
          />
        </div>
      </div>

      <div>
        <label for="dp-manifest" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">
          Manifest (YAML or JSON)
        </label>
        <textarea
          id="dp-manifest"
          value={form.manifest}
          rows="16"
          class="input-field font-mono text-xs"
          oninput={(e) => {
            form = { ...form, manifest: e.currentTarget.value }
            manifestError = ""
          }}
        ></textarea>
        {#if manifestError}
          <p class="mt-1 text-xs text-red-500 font-medium">{manifestError}</p>
        {:else}
          <p class="mt-1 text-xs text-slate-400">Validated server-side against the plugin schema on save.</p>
        {/if}
      </div>

      <div>
        <label for="dp-hosts" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">
          Allowed Hosts
        </label>
        <textarea
          id="dp-hosts"
          value={form.allowedHosts}
          rows="3"
          placeholder={"api.example.com\n*.internal.example.com"}
          class="input-field font-mono text-xs"
          oninput={(e) => (form = { ...form, allowedHosts: e.currentTarget.value })}
        ></textarea>
        <p class="mt-1 text-xs text-slate-400">
          One host per line. Wildcards like <code class="bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] px-1 rounded">*.example.com</code>
          are supported. Private and loopback addresses are always rejected.
        </p>
      </div>

      <div class="rounded-lg border border-[var(--ellmgate-border)] p-4 space-y-3">
        <div class="flex items-center justify-between">
          <span class="text-sm font-medium text-[var(--ellmgate-text)]">Secrets</span>
          <button type="button" class="btn-ghost" onclick={addSecretRow}>
            <Plus class="h-4 w-4" /> Add secret
          </button>
        </div>

        {#if editingId && existingSecretKeys.length > 0}
          <div class="text-xs text-[var(--ellmgate-text-secondary)]">
            Current secrets:
            {#each existingSecretKeys as key}
              <span class="badge badge-purple ml-1 font-mono">{key}</span>
            {/each}
          </div>
          <label class="inline-flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={replaceSecrets} onchange={() => (replaceSecrets = !replaceSecrets)} />
            <span class="text-xs text-[var(--ellmgate-text-secondary)]">
              Replace all secrets with the entries below (leave unchecked to keep existing secrets)
            </span>
          </label>
        {/if}

        {#if !editingId || replaceSecrets}
          {#if secretRows.length === 0}
            <p class="text-xs text-slate-400">
              No secrets. Reference them in the manifest as
              <code class="bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] px-1 rounded">{"{{ secrets.name }}"}</code>.
            </p>
          {/if}
          {#each secretRows as row, i (i)}
            <div class="flex items-center gap-2">
              <input
                type="text"
                value={row.key}
                placeholder="key (e.g. api_key)"
                class="input-field font-mono text-xs flex-1"
                oninput={(e) => (secretRows[i].key = e.currentTarget.value)}
              />
              <input
                type="password"
                value={row.value}
                placeholder="value"
                class="input-field font-mono text-xs flex-1"
                autocomplete="new-password"
                oninput={(e) => (secretRows[i].value = e.currentTarget.value)}
              />
              <button
                type="button"
                class="btn-ghost-destructive p-1.5"
                aria-label="Remove secret"
                onclick={() => removeSecretRow(i)}
              >
                <Trash2 class="h-4 w-4" />
              </button>
            </div>
          {/each}
        {/if}
      </div>

      <div class="flex items-center gap-2">
        <input
          type="checkbox"
          checked={form.enabled}
          id="dp-enabled"
          onchange={() => (form = { ...form, enabled: !form.enabled })}
        />
        <label for="dp-enabled" class="text-sm text-[var(--ellmgate-text)]">Enabled</label>
        <span class="text-xs text-slate-400">(distributed to clients and the gateway when active)</span>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="flex items-center gap-3 px-6 py-4">
      <button class="btn-primary" onclick={handleSave} disabled={saving || !isFormValid()}>
        {saving ? "Saving..." : editingId ? "Update Plugin" : "Create Plugin"}
      </button>
      <button class="btn-ghost" onclick={resetForm}>Cancel</button>
    </div>
  {/snippet}
</Sheet>

<Sheet bind:open={showHelp} title="Declarative plugins" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
        <p>
          Managed plugins are sandboxed integrations described entirely in data. There is no arbitrary code: a plugin
          declares tools, each mapping a validated input to a templated HTTP request and a response projection. The same
          manifest runs in the TUI, desktop, VS Code, WebUI, and the gateway.
        </p>
        <div>
          <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Security envelope</h3>
          <ul class="list-disc pl-5 space-y-1 text-[var(--ellmgate-text-secondary)]">
            <li>Requests may only reach hosts on the per-plugin allowlist.</li>
            <li>Private, loopback, and link-local addresses are always rejected.</li>
            <li>Secrets are injected at call time and never returned to clients or the model.</li>
            <li>Responses are size-capped and redirects are not followed.</li>
          </ul>
        </div>
        <div>
          <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Template syntax</h3>
          <p class="text-[var(--ellmgate-text-secondary)]">
            Values use substitution only, for example
            <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] px-1 rounded font-mono">{"{{ input.city | urlencode }}"}</code
            >. Namespaces are <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] px-1 rounded font-mono">input</code>,
            <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] px-1 rounded font-mono">config</code>,
            <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] px-1 rounded font-mono">secrets</code>, and
            <code class="text-xs bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] px-1 rounded font-mono">steps</code>. There is no
            branching or code execution.
          </p>
        </div>
    </div>
  {/snippet}
</Sheet>
