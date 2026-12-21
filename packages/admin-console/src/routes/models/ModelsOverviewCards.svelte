<script lang="ts">
  import type { ModelType } from "@vindcom/platform-core/schemas/llm-config"
  import { buildModelCatalogChartSegments, type ModelCatalogFilter } from "#lib/model-catalog-utils.ts"

  let { loading, catalogChartModels, filterModelType, handleChartFilter, providerBreakdown }: {
    loading: boolean
    catalogChartModels: Array<{ modelType: ModelType }>
    filterModelType: ModelCatalogFilter
    handleChartFilter: (filter: ModelCatalogFilter) => void
    providerBreakdown: ReadonlyArray<{ id: string; count: number; label: string }>
  } = $props()

  const types = $derived(buildModelCatalogChartSegments(catalogChartModels).filter((row) => row.count > 0))
  const total = $derived(catalogChartModels.length)
</script>

<section class="card p-4" aria-labelledby="model-distribution-heading">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <h2 id="model-distribution-heading" class="text-sm font-semibold">Model distribution</h2>
    {#if filterModelType !== "all"}
      <button type="button" class="text-xs underline underline-offset-4" onclick={() => handleChartFilter("all")}>Clear type filter</button>
    {/if}
  </div>
  <p class="mt-1 text-xs text-[var(--muted-foreground)]">All configured models, including disabled models.</p>
  {#if loading}
    <p class="mt-3 text-sm text-[var(--muted-foreground)]" role="status">Loading distribution…</p>
  {:else if total === 0}
    <p class="mt-3 text-sm text-[var(--muted-foreground)]">No models configured yet. Add a model to see its type and provider here.</p>
  {:else}
    <div class="mt-4 grid gap-5 sm:grid-cols-2 sm:gap-8">
      <div>
        <h3 class="mb-2 text-xs font-medium text-[var(--muted-foreground)]">Types</h3>
        <ul class="space-y-2">
          {#each types as row (row.id)}
            <li>
              {#if row.selectable}
                <button type="button" class="flex w-full items-center justify-between gap-3 rounded px-1 py-1 text-left text-sm hover:bg-[var(--muted)] focus-visible:outline-2 focus-visible:outline-[var(--ring)]" class:bg-[var(--muted)]={filterModelType === row.id} aria-pressed={filterModelType === row.id} aria-label={`Filter by ${row.label}: ${row.count} ${row.count === 1 ? "model" : "models"}`} onclick={() => handleChartFilter(row.id)}>
                  <span>{row.label}</span><span class="tabular-nums">{row.count}</span>
                </button>
              {:else}
                <div class="flex items-center justify-between gap-3 px-1 py-1 text-sm"><span>{row.label}</span><span class="tabular-nums">{row.count}</span></div>
              {/if}
              {#if total > 1}
                <div class="mt-1 h-1 overflow-hidden rounded-full bg-[var(--muted)]" aria-hidden="true" data-distribution-bar="type"><div class="h-full rounded-full bg-[var(--primary)] opacity-60" style:width={`${row.count / total * 100}%`}></div></div>
              {/if}
            </li>
          {/each}
        </ul>
      </div>
      <div>
        <h3 class="mb-2 text-xs font-medium text-[var(--muted-foreground)]">Providers</h3>
        <ul class="space-y-2">
          {#each providerBreakdown as row (row.id)}
            <li>
              <div class="flex items-center justify-between gap-3 px-1 py-1 text-sm"><span class="min-w-0 break-words">{row.label}</span><span class="shrink-0 tabular-nums">{row.count}</span></div>
              {#if total > 1}
                <div class="mt-1 h-1 overflow-hidden rounded-full bg-[var(--muted)]" aria-hidden="true" data-distribution-bar="provider"><div class="h-full rounded-full bg-[var(--primary)] opacity-60" style:width={`${row.count / total * 100}%`}></div></div>
              {/if}
            </li>
          {/each}
        </ul>
      </div>
    </div>
  {/if}
</section>
