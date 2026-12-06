<script lang="ts">
  import IntegrationLogo from "#lib/components/IntegrationLogo.svelte"
  import ModelCatalogTypeChart from "#lib/components/ModelCatalogTypeChart.svelte"
  import type { ModelType } from "@vindcom/platform-core/schemas/llm-config"
  import {
    modelCatalogChartViewLabel,
    type ModelCatalogChartType,
    type ModelCatalogChartView,
    type ModelCatalogFilter,
  } from "#lib/model-catalog-utils.ts"
  import { PROVIDER_ACCENTS, providerAccent } from "./models-form-utils"

  let { loading, catalogChartModels, catalogChartType = $bindable(), catalogChartView = $bindable(), filterModelType, handleChartFilter, providerBreakdown, providerBreakdownMax }: { loading: boolean; catalogChartModels: Array<{ modelType: ModelType }>; catalogChartType: ModelCatalogChartType; catalogChartView: ModelCatalogChartView; filterModelType: ModelCatalogFilter; handleChartFilter: (filter: ModelCatalogFilter) => void; providerBreakdown: ReadonlyArray<{ id: string; count: number; label: string }>; providerBreakdownMax: number } = $props()
</script>

<div class="grid grid-cols-1 gap-6 lg:grid-cols-2">
<div class="card">
  <div class="flex items-center justify-between px-6 pt-5 pb-4 gap-4">
    <div>
      <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">Models by Type</h2>
      <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">
        {modelCatalogChartViewLabel(catalogChartView)}
        {#if !loading && catalogChartModels.length > 0}
          · {catalogChartModels.length.toLocaleString()} total
        {/if}
      </p>
    </div>
    <div class="flex flex-wrap items-center justify-end gap-2 shrink-0">
      <div class="inline-flex rounded-lg border border-[var(--ellmgate-border)] p-0.5 bg-[var(--ellmgate-background)]">
        <button
          type="button"
          class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {catalogChartType === 'bar' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-slate-700 dark:hover:text-slate-200'}"
          onclick={() => { catalogChartType = "bar" }}
        >
          Bar
        </button>
        <button
          type="button"
          class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {catalogChartType === 'line' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-slate-700 dark:hover:text-slate-200'}"
          onclick={() => { catalogChartType = "line" }}
        >
          Line
        </button>
        <button
          type="button"
          class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {catalogChartType === 'pie' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-slate-700 dark:hover:text-slate-200'}"
          onclick={() => { catalogChartType = "pie" }}
        >
          Pie
        </button>
      </div>
      <div class="inline-flex rounded-lg border border-[var(--ellmgate-border)] p-0.5 bg-[var(--ellmgate-background)]">
        <button
          type="button"
          class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {catalogChartView === 'active-only' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-slate-700 dark:hover:text-slate-200'}"
          onclick={() => { catalogChartView = "active-only" }}
        >
          Configured
        </button>
        <button
          type="button"
          class="px-2.5 py-1 text-xs font-medium rounded-md transition-colors {catalogChartView === 'all-types' ? 'bg-[var(--ellmgate-surface)] text-[var(--ellmgate-text)] shadow-sm' : 'text-[var(--ellmgate-text-secondary)] hover:text-slate-700 dark:hover:text-slate-200'}"
          onclick={() => { catalogChartView = "all-types" }}
        >
          All types
        </button>
      </div>
      {#if filterModelType !== "all"}
        <button
          type="button"
          class="text-xs text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 transition-colors"
          onclick={() => handleChartFilter("all")}
        >
          Clear filter
        </button>
      {/if}
    </div>
  </div>
  <div class="px-6 pb-6">
    <ModelCatalogTypeChart
      models={catalogChartModels}
      selectedFilter={filterModelType}
      chartType={catalogChartType}
      chartView={catalogChartView}
      loading={loading}
      onSelectFilter={handleChartFilter}
    />
  </div>
</div>

<div class="card">
  <div class="flex items-center justify-between px-6 pt-5 pb-4 gap-4">
    <div>
      <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">Models by Provider</h2>
      <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">
        Configured models grouped by provider.
        {#if !loading && providerBreakdown.length > 0} · {providerBreakdown.length} providers{/if}
      </p>
    </div>
  </div>
  <div class="px-6 pb-6">
    {#if loading}
      <div class="space-y-3">
        {#each Array(4) as _, i (i)}
          <div class="h-6 animate-pulse rounded bg-[var(--ellmgate-border)]"></div>
        {/each}
      </div>
    {:else if providerBreakdown.length === 0}
      <p class="py-8 text-center text-sm text-[var(--ellmgate-text-secondary)]">No models configured yet.</p>
    {:else}
      <div class="space-y-2.5">
        {#each providerBreakdown as row (row.id)}
          <div class="flex items-center gap-3">
            <span class="provider-chip h-6 w-6 shrink-0" style="--accent: {providerAccent(row.id)}">
              {#if PROVIDER_ACCENTS[row.id]}
                <IntegrationLogo src={`/assets/providers/${row.id}.svg`} color="var(--accent)" class="h-3.5 w-3.5" />
              {/if}
            </span>
            <div class="min-w-0 flex-1">
              <div class="flex items-center justify-between gap-2">
                <span class="truncate text-sm text-[var(--ellmgate-text)]">{row.label}</span>
                <span class="shrink-0 text-xs font-medium text-[var(--ellmgate-text-secondary)]">{row.count}</span>
              </div>
              <div class="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--ellmgate-border)]">
                <div class="h-full rounded-full transition-all" style="width: {(row.count / providerBreakdownMax) * 100}%; background: {providerAccent(row.id)}"></div>
              </div>
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </div>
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
