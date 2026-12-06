<script lang="ts">
  import IntegrationLogo from "#lib/components/IntegrationLogo.svelte"
  import { Brain, FileText, Image, Loader2, RefreshCw, Search, ToggleLeft, ToggleRight, Wrench } from "@lucide/svelte"
  import { providerAccent, type CatalogModel, type CatalogProvider } from "./models-form-utils"

  let { catalog, filteredCatalog, catalogResultCount, catalogLoading, catalogError, catalogRefreshing, flippingKey, catalogSearch = $bindable(), catalogProviderFilter = $bindable(), catalogCapability = $bindable(), isModelConfigured, formatTokenLimit, refreshCatalog, selectFromCatalog }: { catalog: readonly CatalogProvider[]; filteredCatalog: readonly CatalogProvider[]; catalogResultCount: number; catalogLoading: boolean; catalogError: boolean; catalogRefreshing: boolean; flippingKey: string | null; catalogSearch: string; catalogProviderFilter: string; catalogCapability: "all" | "reasoning" | "tools" | "vision"; isModelConfigured: (providerId: string, modelId: string) => boolean; formatTokenLimit: (count: number | null) => string; refreshCatalog: () => Promise<void>; selectFromCatalog: (providerId: string, model: CatalogModel) => void } = $props()
</script>

<div class="card">
  <div class="flex flex-wrap items-center justify-between gap-4 px-6 pt-5 pb-4">
    <div>
      <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">Browse catalog</h2>
      <p class="mt-0.5 text-xs text-[var(--ellmgate-text-secondary)]">
        Pick a model to prefill the Add Model form. Specs and pricing from models.dev (community-maintained) — verify against the provider before billing.
        {#if !catalogLoading && !catalogError} · {catalogResultCount.toLocaleString()} models{/if}
      </p>
    </div>
    <div class="flex flex-wrap items-center gap-2">
      <select
        value={catalogProviderFilter}
        class="input-field text-sm w-auto max-w-[200px]"
        onchange={(e) => { catalogProviderFilter = e.currentTarget.value }}
      >
        <option value="">All providers</option>
        {#each catalog as provider (provider.id)}
          <option value={provider.id}>{provider.name}</option>
        {/each}
      </select>
      <select
        value={catalogCapability}
        class="input-field text-sm w-auto"
        onchange={(e) => { catalogCapability = e.currentTarget.value as typeof catalogCapability }}
      >
        <option value="all">All capabilities</option>
        <option value="reasoning">Reasoning</option>
        <option value="tools">Tools</option>
        <option value="vision">Vision</option>
      </select>
      <div class="relative w-full max-w-[200px]">
        <Search class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input
          type="search"
          value={catalogSearch}
          oninput={(e) => { catalogSearch = e.currentTarget.value }}
          placeholder="Search models…"
          aria-label="Search model catalog"
          class="input-field pl-9"
        />
      </div>
      {#if catalogProviderFilter || catalogCapability !== "all" || catalogSearch}
        <button
          class="btn-ghost"
          onclick={() => { catalogProviderFilter = ""; catalogCapability = "all"; catalogSearch = "" }}
        >
          Clear
        </button>
      {/if}
      <button
        class="btn-secondary inline-flex items-center gap-2"
        onclick={refreshCatalog}
        disabled={catalogRefreshing}
        title="Re-fetch the catalog from models.dev"
      >
        <RefreshCw class="h-4 w-4 {catalogRefreshing ? 'animate-spin' : ''}" />
        {catalogRefreshing ? "Refreshing…" : "Refresh"}
      </button>
    </div>
  </div>
  <div class="px-6 pb-6 space-y-5">
    {#if catalogLoading}
      <div class="flex items-center justify-center gap-2 py-16 text-sm text-[var(--ellmgate-text-secondary)]">
        <Loader2 class="h-4 w-4 animate-spin" /> Loading catalog…
      </div>
    {:else if catalogError}
      <p class="py-16 text-center text-sm text-[var(--ellmgate-text-secondary)]">
        Could not load the model catalog. Please try again later.
      </p>
    {:else if filteredCatalog.length === 0}
      <p class="py-16 text-center text-sm text-[var(--ellmgate-text-secondary)]">
        No models match &ldquo;{catalogSearch}&rdquo;.
      </p>
    {:else}
      {#each filteredCatalog as provider (provider.id)}
        <section class="space-y-2">
          <div class="flex items-center gap-2">
            <span class="provider-chip h-5 w-5" style="--accent: {providerAccent(provider.id)}">
              <IntegrationLogo src={`/assets/providers/${provider.id}.svg`} color="var(--accent)" class="h-3 w-3" />
            </span>
            <h3 class="text-[11px] font-bold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">{provider.name}</h3>
            <span class="text-[11px] text-slate-400">{provider.models.length}</span>
          </div>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {#each provider.models as model (model.id)}
              {@const configured = isModelConfigured(provider.id, model.id)}
              {@const flipping = flippingKey === `${provider.id} ${model.id}`}
              <div
                class="model-card flex flex-col gap-2 rounded-lg border border-[var(--ellmgate-border)] bg-[var(--ellmgate-surface)] p-3 text-left transition-all"
              >
                <div class="flex items-start justify-between gap-2">
                  <div class="flex min-w-0 items-start gap-2">
                    <span class="provider-chip h-7 w-7" style="--accent: {providerAccent(provider.id)}">
                      <IntegrationLogo src={`/assets/providers/${provider.id}.svg`} color="var(--accent)" class="h-4 w-4" />
                    </span>
                    <div class="min-w-0">
                      <div class="truncate text-sm font-medium text-[var(--ellmgate-text)]">{model.name}</div>
                      <div class="truncate font-mono text-[11px] text-[var(--ellmgate-text-secondary)]">{model.id}</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onclick={() => selectFromCatalog(provider.id, model)}
                    disabled={flipping}
                    title={configured ? `${model.id} — already configured; open to reconfigure` : `Configure ${model.id}`}
                    aria-label={configured ? `Reconfigure ${model.name}` : `Configure ${model.name}`}
                    class="-m-1 shrink-0 rounded-md p-1 transition-colors hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_8%,transparent)]"
                  >
                    {#if configured || flipping}
                      <ToggleRight class="h-6 w-6 transition-transform duration-150 {flipping ? 'scale-110 text-[var(--ellmgate-primary)]' : 'text-emerald-500'}" />
                    {:else}
                      <ToggleLeft class="h-6 w-6 text-slate-400 transition-colors hover:text-[var(--ellmgate-primary)]" />
                    {/if}
                  </button>
                </div>
                {#if model.reasoning || model.toolCall || model.inputModalities.includes("image") || model.inputModalities.includes("pdf")}
                  <div class="flex flex-wrap gap-1">
                    {#if model.reasoning}<span class="cap-badge"><Brain class="h-3 w-3" />Reasoning</span>{/if}
                    {#if model.toolCall}<span class="cap-badge"><Wrench class="h-3 w-3" />Tools</span>{/if}
                    {#if model.inputModalities.includes("image")}<span class="cap-badge"><Image class="h-3 w-3" />Vision</span>{/if}
                    {#if model.inputModalities.includes("pdf")}<span class="cap-badge"><FileText class="h-3 w-3" />PDF</span>{/if}
                  </div>
                {/if}
                <div class="mt-auto flex items-center justify-between border-t border-[var(--ellmgate-border)] pt-2 text-[11px] text-[var(--ellmgate-text-secondary)]">
                  <span>{formatTokenLimit(model.contextLimit)} context</span>
                  <span class="font-medium text-[var(--ellmgate-text)]">
                    {model.cost ? `$${model.cost.input} / $${model.cost.output}` : "—"}
                  </span>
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
  .cap-badge {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    border-radius: 0.375rem;
    padding: 0.0625rem 0.375rem;
    font-size: 10px;
    font-weight: 500;
    color: var(--ellmgate-text-secondary);
    background: color-mix(in srgb, var(--ellmgate-text-secondary) 12%, transparent);
  }
</style>
