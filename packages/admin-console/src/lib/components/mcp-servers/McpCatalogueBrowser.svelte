<script lang="ts">
  import { Search, ToggleLeft, ToggleRight } from "@lucide/svelte"
  import IntegrationLogo from "#lib/components/IntegrationLogo.svelte"
  import {
    getMcpServerPresetGroups,
    isMcpServerPresetConfigured,
    type McpServerPreset,
  } from "#lib/mcp-server-presets.ts"
  import { categoryAccent } from "./mcp-category-accent"

  let {
    configuredServerNames,
    onConfigure,
  }: {
    configuredServerNames: readonly string[]
    onConfigure: (preset: McpServerPreset) => void
  } = $props()

  let integrationSearch = $state("")
  let catalogCategoryFilter = $state("source-control")
  let flippingKey = $state<string | null>(null)

  const presetGroups = getMcpServerPresetGroups()

  function isPresetConfigured(preset: McpServerPreset): boolean {
    return isMcpServerPresetConfigured(preset, configuredServerNames)
  }

  function presetMatchesSearch(preset: McpServerPreset, categoryLabel: string, query: string): boolean {
    const haystack = `${preset.label} ${preset.description} ${preset.typeLabel} ${categoryLabel}`.toLowerCase()
    return query
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .every((term) => haystack.includes(term))
  }

  const filteredPresetGroups = $derived.by(() => {
    const query = integrationSearch.trim()
    return presetGroups
      .filter((group) => catalogCategoryFilter === "all" || group.category.id === catalogCategoryFilter)
      .map((group) => ({
        category: group.category,
        presets: group.presets.filter((preset) => {
          if (!query) return true
          return presetMatchesSearch(preset, group.category.label, query)
        }),
      }))
      .filter((group) => group.presets.length > 0)
  })

  const catalogResultCount = $derived(
    filteredPresetGroups.reduce((sum, group) => sum + group.presets.length, 0),
  )

  function selectFromCatalog(preset: McpServerPreset) {
    if (flippingKey) return
    flippingKey = preset.id
    setTimeout(() => {
      onConfigure(preset)
      flippingKey = null
    }, 260)
  }
</script>

<div class="card">
  <div class="flex flex-wrap items-center justify-between gap-4 px-6 pt-5 pb-4">
    <div>
      <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">Browse integrations</h2>
      <p class="mt-0.5 text-xs text-[var(--ellmgate-text-secondary)]">
        Pick an integration to open a prefilled configuration. · {catalogResultCount} integrations
      </p>
    </div>
    <div class="flex flex-wrap items-center gap-2">
      <select
        value={catalogCategoryFilter}
        class="input-field text-sm w-auto max-w-[220px]"
        onchange={(e) => { catalogCategoryFilter = e.currentTarget.value }}
      >
        <option value="all">All categories</option>
        {#each presetGroups as group (group.category.id)}
          <option value={group.category.id}>{group.category.label}</option>
        {/each}
      </select>
      <div class="relative w-full max-w-[200px]">
        <Search class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ellmgate-text-secondary)]" />
        <input
          type="search"
          value={integrationSearch}
          oninput={(e) => { integrationSearch = e.currentTarget.value }}
          placeholder="Search integrations…"
          aria-label="Search integrations"
          class="input-field pl-9"
        />
      </div>
      {#if catalogCategoryFilter !== "source-control" || integrationSearch}
        <button
          class="btn-ghost"
          onclick={() => { catalogCategoryFilter = "source-control"; integrationSearch = "" }}
        >
          Clear
        </button>
      {/if}
    </div>
  </div>
  <div class="px-6 pb-6 space-y-5">
    {#if filteredPresetGroups.length === 0}
      <p class="py-16 text-center text-sm text-[var(--ellmgate-text-secondary)]">
        No integrations match the current filters.
      </p>
    {:else}
      {#each filteredPresetGroups as group (group.category.id)}
        <section class="space-y-2">
          <div class="flex items-center gap-2">
            <h3 class="text-[11px] font-bold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">{group.category.label}</h3>
            <span class="text-[11px] text-[var(--ellmgate-text-secondary)]">{group.presets.length}</span>
          </div>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {#each group.presets as preset (preset.id)}
              {@const configured = isPresetConfigured(preset)}
              {@const flipping = flippingKey === preset.id}
              <div
                class="preset-card flex flex-col gap-2 rounded-lg border border-[var(--ellmgate-border)] bg-[var(--ellmgate-surface)] p-3 text-left transition-all"
              >
                <div class="flex items-start justify-between gap-2">
                  <div class="flex min-w-0 items-center gap-2">
                    <span class="provider-chip h-7 w-7 shrink-0" style="--accent: {categoryAccent(group.category.id)}">
                      {#if preset.logoSrc}
                        <IntegrationLogo src={preset.logoSrc} color="var(--accent)" class="h-4 w-4" />
                      {:else}
                        <span class="text-xs font-semibold" style="color: var(--accent)">{preset.label.charAt(0)}</span>
                      {/if}
                    </span>
                    <span class="truncate text-sm font-medium text-[var(--ellmgate-text)]">{preset.label}</span>
                  </div>
                  <button
                    type="button"
                    onclick={() => selectFromCatalog(preset)}
                    disabled={flipping}
                    title={configured ? `${preset.label} — already configured; open to reconfigure` : `Configure ${preset.label}`}
                    aria-label={configured ? `Reconfigure ${preset.label}` : `Configure ${preset.label}`}
                    class="-m-1 shrink-0 rounded-md p-1 transition-colors hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_8%,transparent)]"
                  >
                    {#if configured || flipping}
                      <ToggleRight class="h-6 w-6 transition-transform duration-150 {flipping ? 'scale-110 text-[var(--ellmgate-primary)]' : 'text-emerald-500'}" />
                    {:else}
                      <ToggleLeft class="h-6 w-6 text-[var(--ellmgate-text-secondary)] transition-colors hover:text-[var(--ellmgate-primary)]" />
                    {/if}
                  </button>
                </div>
                <p class="line-clamp-2 text-[11px] leading-snug text-[var(--ellmgate-text-secondary)]">{preset.description}</p>
                <div class="mt-auto flex items-center justify-between border-t border-[var(--ellmgate-border)] pt-2 text-[11px] text-[var(--ellmgate-text-secondary)]">
                  <span>{preset.typeLabel}</span>
                </div>
              </div>
            {/each}
          </div>
        </section>
      {/each}
    {/if}
  </div>
</div>

<style>
  .provider-chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    border-radius: 0.5rem;
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 22%, transparent);
  }
</style>
