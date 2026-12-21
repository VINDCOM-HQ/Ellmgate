<script lang="ts">
  import { ExternalLink, RefreshCw } from "@lucide/svelte"
  import {
    searchServiceAlertClass,
    searchServiceDotTone,
    searchServiceStatusView,
    type SearchHealth,
  } from "./search-service-status"

  let {
    health,
    loading,
    onrefresh,
    ondetails,
  }: {
    health: SearchHealth | null
    loading: boolean
    onrefresh: () => void
    ondetails?: () => void
  } = $props()

  const view = $derived(health ? searchServiceStatusView(health) : null)
</script>

<section aria-label="Web search status" data-testid="search-index-summary">
  {#if !view}
    <div class="alert border-[var(--ellmgate-border)] bg-[var(--card)]" role="status" aria-busy="true">
      <span class="status-dot mt-1.5" aria-hidden="true"></span>
      <p class="text-[var(--ellmgate-text-secondary)]">Checking the search service that runs your Ellmgate search index…</p>
    </div>
  {:else}
    <div class="alert {searchServiceAlertClass(view.tone)}" role="status" data-tone={view.tone} data-testid="search-service-status">
      <span class="status-dot mt-1.5" data-tone={searchServiceDotTone(view.tone)} aria-hidden="true"></span>
      <div class="min-w-0 flex-1 space-y-1">
        <p class="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span class="font-medium">{view.headline}</span>
          <span class="text-[var(--ellmgate-text-secondary)]">Searches use your Ellmgate search index.</span>
        </p>
        {#if view.tone !== "success"}
          <p class="text-[var(--ellmgate-text)]">{view.detail}</p>
        {/if}
        {#if view.docs || ondetails}
          <p class="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5">
            {#if view.docs}
              <a
                href={view.docs.href}
                target="_blank"
                rel="noopener noreferrer"
                class="inline-flex items-center gap-1 font-medium underline"
              >
                {view.docs.label}
                <ExternalLink class="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            {/if}
            {#if ondetails}
              <button type="button" class="font-medium underline" onclick={ondetails}>Engine details</button>
            {/if}
          </p>
        {/if}
      </div>
      <button
        type="button"
        class="icon-btn shrink-0"
        onclick={onrefresh}
        disabled={loading}
        aria-label="Check the search service again"
        title="Check again"
      >
        <RefreshCw class="h-4 w-4 {loading ? 'motion-safe:animate-spin' : ''}" strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  {/if}
</section>
