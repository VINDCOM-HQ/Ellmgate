<script lang="ts">
  import { ArrowRight } from "@lucide/svelte"
  import { buildModelsByProvider } from "../../routes/models/models-form-utils"

  let {
    models,
    loading = false,
  }: {
    models: readonly { providerId: string }[]
    loading?: boolean
  } = $props()

  const MAX_VISIBLE_PROVIDERS = 6
  const providers = $derived(buildModelsByProvider(models))
  const visibleProviders = $derived(providers.slice(0, MAX_VISIBLE_PROVIDERS))
</script>

<div class="card">
  <div class="flex items-center justify-between px-6 pt-5 pb-4 gap-4">
    <div>
      <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">Models by Provider</h2>
      <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">
        Configured models grouped by provider.
        {#if !loading && providers.length > 0}
          {#if providers.length > MAX_VISIBLE_PROVIDERS}
            · Top {MAX_VISIBLE_PROVIDERS} of {providers.length} providers
          {:else}
            · {providers.length} {providers.length === 1 ? "provider" : "providers"}
          {/if}
        {/if}
      </p>
    </div>
    <a href="/models" class="icon-btn" aria-label="Model catalog" title="Model catalog">
      <ArrowRight class="h-4 w-4" />
    </a>
  </div>

  <div class="px-6 pb-6">
    {#if loading}
      <div class="space-y-2.5">
        {#each Array(3) as _}
          <div class="flex items-center gap-3">
            <span class="skeleton h-6 w-6 shrink-0 rounded-lg"></span>
            <div class="min-w-0 flex-1">
              <span class="skeleton block h-3.5 w-24 rounded"></span>
              <span class="skeleton mt-1.5 block h-1.5 w-full rounded-full"></span>
            </div>
          </div>
        {/each}
      </div>
    {:else if providers.length === 0}
      <p class="text-sm text-[var(--ellmgate-text-secondary)] py-2">No models configured yet.</p>
    {:else}
      <div class="space-y-2.5">
        {#each visibleProviders as provider (provider.id)}
          <div class="flex items-center gap-3">
            <span class="provider-chip h-6 w-6 shrink-0" style="--accent: {provider.accent};">
              {#if provider.iconUrl}
                <span
                  aria-hidden="true"
                  class="inline-block shrink-0 bg-current h-3.5 w-3.5"
                  style="color: var(--accent); mask: url('{provider.iconUrl}') center center / contain no-repeat; -webkit-mask: url('{provider.iconUrl}') center center / contain no-repeat;"
                ></span>
              {:else}
                <span class="text-[11px] font-semibold uppercase" style="color: var(--accent);">
                  {provider.label.charAt(0)}
                </span>
              {/if}
            </span>
            <div class="min-w-0 flex-1">
              <div class="flex items-center justify-between gap-2">
                <span class="truncate text-sm text-[var(--ellmgate-text)]">{provider.label}</span>
                <span class="shrink-0 text-xs font-medium text-[var(--ellmgate-text-secondary)]">{provider.count}</span>
              </div>
              <div class="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--ellmgate-border)]">
                <div
                  class="h-full rounded-full transition-all"
                  style="width: {provider.percent}%; background: {provider.accent};"
                ></div>
              </div>
            </div>
          </div>
        {/each}
      </div>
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
