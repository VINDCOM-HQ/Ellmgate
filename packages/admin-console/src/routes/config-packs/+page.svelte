<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { page } from "$app/state"
  import Sheet from "#lib/components/Sheet.svelte"
  import Tabs from "#lib/components/Tabs.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import ConfigPackImportResults from "#lib/components/config-packs/ConfigPackImportResults.svelte"
  import {
    CONFLICT_STRATEGIES,
    DEFAULT_CONFLICT_STRATEGY,
    SETTINGS_STRATEGY_NOTE,
    canImportConfigPacks,
    settingsSectionBadge,
    importRequestBody,
    type ConfigPackApplyResult,
    type ConflictStrategy,
  } from "#lib/config-pack-import.ts"
  import {
    PackageOpen, Download, Upload, Check, AlertTriangle,
    ChevronRight, FileUp, X, CircleHelp,
  } from "@lucide/svelte"

  interface SectionInfo {
    key: string
    label: string
    group: "collections" | "settings"
    description: string
  }

  const ALL_SECTIONS: SectionInfo[] = [
    { key: "personas", label: "Personas", group: "collections", description: "Agent personas and model routing" },
    { key: "policies", label: "Policies", group: "collections", description: "Tool and model access policies" },
    { key: "skills", label: "Skills", group: "collections", description: "Managed skill documents" },
    { key: "commands", label: "Commands", group: "collections", description: "Slash command templates" },
    { key: "agentsMdTemplates", label: "AGENTS.md templates", group: "collections", description: "AGENTS.md templates (assignments are not exported)" },
    { key: "securityConfig", label: "Security", group: "settings", description: "Scanning and protection settings" },
    { key: "webSearch", label: "Web Search", group: "settings", description: "Domain allow/blocklists" },
    {
      key: "memoryConfig",
      label: "Context and sessions",
      group: "settings",
      description: "Compaction, context window and session retention settings",
    },
    {
      key: "memoryPolicy",
      label: "Workspace memory",
      group: "settings",
      description: "Agent workspace memory on or off, retention, limits and blocked categories",
    },
    { key: "configLists", label: "Instructions", group: "settings", description: "Instruction string arrays" },
    { key: "languagePolicy", label: "Language & Style", group: "settings", description: "Response language, spelling, tone and wording rules" },
  ]

  const collectionSections = ALL_SECTIONS.filter((s) => s.group === "collections")
  const settingsSections = ALL_SECTIONS.filter((s) => s.group === "settings")

  let activeTab = $state("export")
  let showHelp = $state(false)

  let exportPackName = $state("Config Pack")
  let exportPackDescription = $state("")
  let selectedExportSections: Set<string> = $state(new Set())
  let exporting = $state(false)

  function toggleExportSection(key: string) {
    const next = new Set(selectedExportSections)
    if (next.has(key)) {
      next.delete(key)
    } else {
      next.add(key)
    }
    selectedExportSections = next
  }

  function selectAllExport() {
    selectedExportSections = new Set(ALL_SECTIONS.map((s) => s.key))
  }

  function clearAllExport() {
    selectedExportSections = new Set()
  }

  async function handleExport() {
    if (selectedExportSections.size === 0) {
      addToast("Select at least one section to export.", "warning")
      return
    }

    exporting = true
    try {
      const params = new URLSearchParams({
        sections: Array.from(selectedExportSections).join(","),
        name: exportPackName,
        description: exportPackDescription,
      })
      const response = await consoleFetch(`/api/v1/config-pack-exports?${params}`, {
        headers: { Accept: "application/yaml, application/json" },
      })
      if (!response.ok) {
        const err = await response.json().catch(() => ({ error: "Export failed" }))
        addToast(errorMessageOf(err, "Export failed"), "error")
        return
      }
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      a.download = `config-pack-${new Date().toISOString().slice(0, 10)}.yaml`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
      addToast("Configuration pack exported.")
    } catch {
      addToast("Export failed.", "error")
    } finally {
      exporting = false
    }
  }

  type ImportStep = "choose" | "preview" | "applying" | "done"

  let importStep: ImportStep = $state("choose")
  let importYaml = $state("")
  let importFileName = $state("")
  let previewing = $state(false)

  interface PreviewData {
    version: number
    meta: { name: string; description: string; exportedAt: string; exportedBy: string }
    sections: Record<string, { count: number; valid: boolean; errors: string[] }>
    unknownSections: string[]
    warnings?: string[]
  }

  let previewData: PreviewData | null = $state(null)
  let selectedImportSections: Set<string> = $state(new Set())
  let conflictStrategy: ConflictStrategy = $state(DEFAULT_CONFLICT_STRATEGY)
  let applying = $state(false)

  let applyResults: Record<string, ConfigPackApplyResult> | null = $state(null)
  const canImport = $derived(canImportConfigPacks(page.data.permissionFlags))

  function handleFileSelect(e: Event) {
    const input = e.target as HTMLInputElement
    const file = input.files?.[0]
    if (!file) return

    importFileName = file.name
    const reader = new FileReader()
    reader.onload = async () => {
      importYaml = reader.result as string
      await loadPreview()
    }
    reader.readAsText(file)
    input.value = ""
  }

  async function loadPreview() {
    previewing = true
    try {
      const response = await consoleFetch("/api/v1/config-packs/previews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ yaml: importYaml }),
      })
      if (!response.ok) {
        const err = await response.json().catch(() => ({ error: "Preview failed" }))
        addToast(errorMessageOf(err, "Failed to parse configuration pack."), "error")
        resetImport()
        return
      }
      const json = await response.json()
      previewData = json.data
      const validKeys = Object.entries(json.data.sections)
        .filter(([, v]) => (v as PreviewData["sections"][string]).valid)
        .map(([k]) => k)
      selectedImportSections = new Set(validKeys)
      importStep = "preview"
    } catch {
      addToast("Failed to parse configuration pack.", "error")
      resetImport()
    } finally {
      previewing = false
    }
  }

  function toggleImportSection(key: string) {
    const next = new Set(selectedImportSections)
    if (next.has(key)) {
      next.delete(key)
    } else {
      next.add(key)
    }
    selectedImportSections = next
  }

  async function handleApply() {
    if (selectedImportSections.size === 0) {
      addToast("Select at least one section to import.", "warning")
      return
    }

    applying = true
    importStep = "applying"
    try {
      const response = await consoleFetch("/api/v1/config-packs/imports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(importRequestBody(importYaml, selectedImportSections, conflictStrategy)),
      })
      if (!response.ok) {
        const err = await response.json().catch(() => ({ error: "Import failed" }))
        addToast(errorMessageOf(err, "Import failed."), "error")
        importStep = "preview"
        return
      }
      const json = await response.json()
      applyResults = json.data.results

      let totalCreated = 0
      let totalUpdated = 0
      let totalErrors = 0
      for (const r of Object.values(json.data.results) as ConfigPackApplyResult[]) {
        totalCreated += r.created
        totalUpdated += r.updated
        totalErrors += r.errors.length
      }

      if (totalErrors > 0) {
        addToast(`Import completed with ${totalErrors} error(s).`, "warning")
      } else {
        addToast(`Import complete: ${totalCreated} created, ${totalUpdated} updated.`)
      }
      importStep = "done"
    } catch {
      addToast("Import failed.", "error")
      importStep = "preview"
    } finally {
      applying = false
    }
  }

  function resetImport() {
    importStep = "choose"
    importYaml = ""
    importFileName = ""
    previewData = null
    selectedImportSections = new Set()
    conflictStrategy = DEFAULT_CONFLICT_STRATEGY
    applyResults = null
  }

  function sectionLabel(key: string): string {
    return ALL_SECTIONS.find((s) => s.key === key)?.label ?? key
  }

  const SINGLETON_KEYS = new Set(settingsSections.map((s) => s.key))
  const selectedHasSingletons = $derived(
    Array.from(selectedImportSections).some((k) => SINGLETON_KEYS.has(k)),
  )
</script>

<svelte:head>
  <title>Config Packs - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <div class="flex items-center justify-between">
    <div>
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Configuration Packs</h1>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">Export and import reusable configuration templates.</p>
    </div>
    <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="How to use configuration packs">
      <CircleHelp class="h-4 w-4" />
    </button>
  </div>

  <Tabs
    bind:value={activeTab}
    tabs={[
      { id: "export", label: "Export" },
      ...(canImport ? [{ id: "import", label: "Import" }] : []),
    ]}
  >
    {#snippet children(tab)}
      {#if tab === "export"}
        <div class="space-y-6">
          <div class="card p-5 space-y-4">
            <h2 class="text-sm font-medium text-[var(--ellmgate-text)]">Pack Metadata</h2>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label for="export-name" class="block text-sm font-medium text-[var(--ellmgate-text-secondary)] mb-1">Name</label>
                <input
                  id="export-name"
                  type="text"
                  class="input-field"
                  value={exportPackName}
                  oninput={(e) => { exportPackName = e.currentTarget.value }}
                  placeholder="e.g., SOC2 Compliance Baseline"
                />
              </div>
              <div>
                <label for="export-desc" class="block text-sm font-medium text-[var(--ellmgate-text-secondary)] mb-1">Description</label>
                <input
                  id="export-desc"
                  type="text"
                  class="input-field"
                  value={exportPackDescription}
                  oninput={(e) => { exportPackDescription = e.currentTarget.value }}
                  placeholder="Optional description for this pack"
                />
              </div>
            </div>
          </div>

          <div class="card p-5 space-y-4">
            <div class="flex items-center justify-between">
              <h2 class="text-sm font-medium text-[var(--ellmgate-text)]">Select Sections</h2>
              <div class="flex items-center gap-2">
                <button class="text-xs font-medium text-[var(--ellmgate-info)] hover:underline" onclick={selectAllExport}>
                  Select All
                </button>
                <span class="text-[var(--ellmgate-text-secondary)]">|</span>
                <button class="text-xs font-medium text-[var(--ellmgate-text-secondary)] hover:text-[var(--ellmgate-text)]" onclick={clearAllExport}>
                  Clear
                </button>
              </div>
            </div>

            <div>
              <p class="text-xs font-medium text-[var(--ellmgate-text-secondary)] uppercase tracking-wider mb-2">Agent Configuration</p>
              <div class="flex flex-wrap gap-2">
                {#each collectionSections as section}
                  {@const selected = selectedExportSections.has(section.key)}
                  <button
                    type="button"
                    class="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm transition-colors
                      {selected
                        ? 'border-[var(--ellmgate-primary)] bg-[color-mix(in_srgb,var(--ellmgate-primary)_10%,transparent)] text-[var(--ellmgate-text)]'
                        : 'border-[var(--ellmgate-border)] text-[var(--ellmgate-text-secondary)] hover:border-[color-mix(in_srgb,var(--ellmgate-text)_30%,var(--ellmgate-border))]'}"
                    onclick={() => toggleExportSection(section.key)}
                    title={section.description}
                  >
                    {#if selected}
                      <Check class="h-3.5 w-3.5" strokeWidth={2} />
                    {/if}
                    {section.label}
                  </button>
                {/each}
              </div>
            </div>

            <div>
              <p class="text-xs font-medium text-[var(--ellmgate-text-secondary)] uppercase tracking-wider mb-2">Platform Settings</p>
              <div class="flex flex-wrap gap-2">
                {#each settingsSections as section}
                  {@const selected = selectedExportSections.has(section.key)}
                  <button
                    type="button"
                    class="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm transition-colors
                      {selected
                        ? 'border-[var(--ellmgate-primary)] bg-[color-mix(in_srgb,var(--ellmgate-primary)_10%,transparent)] text-[var(--ellmgate-text)]'
                        : 'border-[var(--ellmgate-border)] text-[var(--ellmgate-text-secondary)] hover:border-[color-mix(in_srgb,var(--ellmgate-text)_30%,var(--ellmgate-border))]'}"
                    onclick={() => toggleExportSection(section.key)}
                    title={section.description}
                  >
                    {#if selected}
                      <Check class="h-3.5 w-3.5" strokeWidth={2} />
                    {/if}
                    {section.label}
                  </button>
                {/each}
              </div>
            </div>
          </div>

          <div class="flex justify-end">
            <button
              class="btn-primary inline-flex items-center gap-2"
              onclick={handleExport}
              disabled={exporting || selectedExportSections.size === 0}
            >
              <Download class="h-4 w-4" strokeWidth={2} />
              {exporting ? "Exporting..." : "Export YAML"}
            </button>
          </div>
        </div>

      {:else if tab === "import" && canImport}
        <div class="space-y-6">
          {#if importStep === "choose" || (importStep === "preview" && previewing)}
            <div class="card p-8">
              <div class="flex flex-col items-center gap-4 text-center">
                <div class="h-12 w-12 rounded-xl bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))] flex items-center justify-center">
                  <FileUp class="h-6 w-6 text-[var(--ellmgate-text-secondary)]" strokeWidth={1.5} />
                </div>
                <div>
                  <p class="text-sm font-medium text-[var(--ellmgate-text)]">Upload a configuration pack</p>
                  <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-1">Accepts .yaml and .yml files up to 5MB</p>
                </div>
                <label class="btn-primary inline-flex items-center gap-2 cursor-pointer {previewing ? 'opacity-50 pointer-events-none' : ''}">
                  <Upload class="h-4 w-4" strokeWidth={2} />
                  {previewing ? "Parsing..." : "Choose File"}
                  <input
                    type="file"
                    accept=".yaml,.yml"
                    class="hidden"
                    onchange={handleFileSelect}
                    disabled={previewing}
                  />
                </label>
              </div>
            </div>

          {:else if importStep === "preview"}
            {#if previewData}
              <div class="card p-5 space-y-5">
                <div class="flex items-start justify-between">
                  <div>
                    <h2 class="text-sm font-medium text-[var(--ellmgate-text)]">{previewData.meta.name}</h2>
                    {#if previewData.meta.description}
                      <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">{previewData.meta.description}</p>
                    {/if}
                    <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-1">
                      File: <span class="font-mono">{importFileName}</span>
                      {#if previewData.meta.exportedAt}
                        &middot; Exported: {new Date(previewData.meta.exportedAt).toLocaleDateString()}
                      {/if}
                      {#if previewData.meta.exportedBy}
                        &middot; By: {previewData.meta.exportedBy}
                      {/if}
                    </p>
                  </div>
                  <button
                    class="btn-ghost p-1.5 rounded-md"
                    onclick={resetImport}
                    title="Choose different file"
                  >
                    <X class="h-4 w-4" strokeWidth={2} />
                  </button>
                </div>

                {#if previewData.unknownSections.length > 0}
                  <div class="alert alert-warning" role="status">
                    <AlertTriangle class="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <p class="text-xs">
                      This pack contains unrecognized sections that will be skipped: <span class="font-mono">{previewData.unknownSections.join(", ")}</span>
                    </p>
                  </div>
                {/if}

                {#if previewData.warnings && previewData.warnings.length > 0}
                  <div class="alert alert-warning" role="alert" data-testid="config-pack-preview-warnings">
                    <AlertTriangle class="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <ul class="space-y-1 text-xs">
                      {#each previewData.warnings as warning (warning)}
                        <li>{warning}</li>
                      {/each}
                    </ul>
                  </div>
                {/if}

                <div>
                  <p class="text-xs font-medium text-[var(--ellmgate-text-secondary)] uppercase tracking-wider mb-2">Sections to import</p>
                  <div class="space-y-1.5">
                    {#each Object.entries(previewData.sections) as [key, info]}
                      {@const selected = selectedImportSections.has(key)}
                      {@const label = sectionLabel(key)}
                      <label class="flex items-center gap-3 rounded-lg px-3 py-2 cursor-pointer hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)] transition-colors">
                        <input
                          type="checkbox"
                          checked={selected}
                          onchange={() => toggleImportSection(key)}
                          class="rounded border-[var(--ellmgate-border)]"
                          disabled={!info.valid}
                        />
                        <div class="flex-1 min-w-0">
                          <span class="text-sm font-medium text-[var(--ellmgate-text)]">{label}</span>
                          <span class="ml-2 text-xs text-[var(--ellmgate-text-secondary)]">
                            {info.count} {info.count === 1 ? "item" : "items"}
                          </span>
                        </div>
                        {#if !info.valid}
                          <span class="badge badge-red text-[10px]">Invalid</span>
                        {/if}
                        {#if SINGLETON_KEYS.has(key)}
                          <span class="text-[10px] text-[var(--ellmgate-text-secondary)]">{settingsSectionBadge(conflictStrategy)}</span>
                        {/if}
                      </label>
                    {/each}
                  </div>
                </div>

                <div>
                  <p class="text-xs font-medium text-[var(--ellmgate-text-secondary)] uppercase tracking-wider mb-2">Conflict strategy</p>
                  <div class="flex gap-2">
                    {#each CONFLICT_STRATEGIES as option (option.value)}
                      {@const active = conflictStrategy === option.value}
                      <button
                        type="button"
                        class="flex-1 rounded-lg border px-4 py-2.5 text-left transition-all
                          {active
                            ? 'border-[var(--ellmgate-primary)] bg-[color-mix(in_srgb,var(--ellmgate-primary)_8%,transparent)]'
                            : 'border-[var(--ellmgate-border)]/50 hover:border-[color-mix(in_srgb,var(--ellmgate-text)_30%,var(--ellmgate-border))]'}"
                        onclick={() => { conflictStrategy = option.value }}
                      >
                        <span class="block text-sm font-medium {active ? 'text-[var(--ellmgate-text)]' : 'text-[var(--ellmgate-text-secondary)]'}">{option.label}</span>
                        <span class="block text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">{option.desc}</span>
                      </button>
                    {/each}
                  </div>
                  {#if selectedHasSingletons}
                    <p class="alert alert-warning mt-2 py-2 text-xs" role="status">
                      <AlertTriangle class="h-4 w-4 shrink-0" aria-hidden="true" />
                      {SETTINGS_STRATEGY_NOTE}
                    </p>
                  {/if}
                </div>

                <div class="flex justify-end pt-2">
                  <button
                    class="btn-primary inline-flex items-center gap-2"
                    onclick={handleApply}
                    disabled={applying || selectedImportSections.size === 0}
                  >
                    <Upload class="h-4 w-4" strokeWidth={2} />
                    Apply Configuration
                  </button>
                </div>
              </div>
            {/if}

          {:else if importStep === "applying"}
            <div class="card p-12 flex flex-col items-center gap-3">
              <div class="h-8 w-8 animate-spin rounded-full border-2 border-[var(--ellmgate-border)] border-t-[var(--ellmgate-primary)]"></div>
              <p class="text-sm text-[var(--ellmgate-text-secondary)]">Applying configuration...</p>
            </div>

          {:else if importStep === "done" && applyResults}
            <div class="card p-5 space-y-4">
              <div class="flex items-center justify-between">
                <h2 class="text-sm font-medium text-[var(--ellmgate-text)]">Import Results</h2>
                <button class="text-xs font-medium text-[var(--ellmgate-info)] hover:underline" onclick={resetImport}>
                  Import Another
                </button>
              </div>
              <ConfigPackImportResults results={applyResults} labelOf={sectionLabel} />
            </div>
          {/if}
        </div>
      {/if}
    {/snippet}
  </Tabs>
</div>

<Sheet bind:open={showHelp} title="Configuration Packs" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>Configuration packs let you export selected admin console settings as YAML and import them into other environments. Use packs to promote config from dev to staging to production, or share baseline templates across tenants.</p>
      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Export Sections (15)</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]">
              <tr>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[120px]">Section</th>
                <th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Description</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)] text-[var(--ellmgate-text-secondary)]">
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Personas</td><td class="px-4 py-2.5">Agent personas and model routing</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Policies</td><td class="px-4 py-2.5">Tool and model access policies</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Skills</td><td class="px-4 py-2.5">Managed skill documents</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Commands</td><td class="px-4 py-2.5">Slash command templates</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Security</td><td class="px-4 py-2.5">Scanning and protection settings</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Web Search</td><td class="px-4 py-2.5">Domain allow/blocklists</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Memory</td><td class="px-4 py-2.5">Memory and compaction settings</td></tr>
              <tr><td class="px-4 py-2.5 font-medium text-[var(--ellmgate-text)] align-top">Instructions</td><td class="px-4 py-2.5">System instruction content</td></tr>
            </tbody>
          </table>
        </div>
      </div>
      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Export</h3>
        <ol class="space-y-1.5 list-decimal list-inside text-[var(--ellmgate-text-secondary)]">
          <li>Name the pack and add an optional description.</li>
          <li>Select sections to include from the list above.</li>
          <li>Download the generated YAML file.</li>
        </ol>
      </div>
      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Import</h3>
        <ol class="space-y-1.5 list-decimal list-inside text-[var(--ellmgate-text-secondary)]">
          <li>Upload or paste YAML from an exported pack.</li>
          <li><strong>Preview</strong> &mdash; review which sections will be created or updated, with item counts and validation errors.</li>
          <li>Select sections to apply and choose a conflict strategy.</li>
          <li>Apply and review the results summary.</li>
        </ol>
      </div>
      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Conflict Strategy</h3>
        <div class="bg-[var(--ellmgate-background)] rounded-lg p-4 border border-[var(--ellmgate-border)] space-y-2 text-[var(--ellmgate-text-secondary)]">
          <p><strong class="text-[var(--ellmgate-text)]">Skip existing</strong>: only add items that do not already exist (match by name), and keep any settings section this organisation already has.</p>
          <p><strong class="text-[var(--ellmgate-text)]">Replace all</strong>: delete existing items in the section and replace them with the pack contents, and replace existing settings sections.</p>
          <p class="text-xs text-[var(--ellmgate-text-secondary)] pt-2 border-t border-[var(--ellmgate-border)]">A settings section (Security, Web Search and the others) is written by Skip existing only when this organisation has none yet.</p>
        </div>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { showHelp = false }}>Got it</button></div>
  {/snippet}
</Sheet>
