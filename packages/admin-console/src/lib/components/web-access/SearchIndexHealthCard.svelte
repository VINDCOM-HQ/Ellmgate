<script lang="ts">
  import { RefreshCw } from "@lucide/svelte"
  import { healthBadge, healthLabel, healthReasonText } from "./web-access-display"
  import type { SearchHealth } from "./search-service-status"

  let {
    health,
    loading,
    onrefresh,
  }: {
    health: SearchHealth | null
    loading: boolean
    onrefresh: () => void
  } = $props()

  const CATEGORY_LABELS = [
    { id: "general", label: "General" },
    { id: "news", label: "News" },
    { id: "it", label: "IT" },
    { id: "science", label: "Science" },
  ] as const
</script>

<div class="card p-6 space-y-4" data-testid="search-index-health">
  <div class="flex items-start justify-between gap-4">
    <div>
      <div class="flex items-center gap-2">
        <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Search service</h2>
        {#if health}
          <span class="badge {healthBadge(health.status)}">{healthLabel(health.status)}</span>
        {/if}
      </div>
      <p class="text-sm text-[var(--ellmgate-text-secondary)] mt-0.5">
        The gateway checks the search index (SearXNG) and the public engines behind it, without running a search.
      </p>
    </div>
    <button class="icon-btn" onclick={onrefresh} disabled={loading} aria-label="Check search index health again" title="Check again">
      <RefreshCw class="h-4 w-4" strokeWidth={1.75} />
    </button>
  </div>

  {#if loading && !health}
    <p class="text-sm text-[var(--ellmgate-text-secondary)]">Checking the search index…</p>
  {:else if health && health.status === "unavailable"}
    <div class="alert alert-warning">{healthReasonText(health.reason)}</div>
  {:else if health}
    {#if health.reason}
      <div class="alert {health.status === 'down' || health.status === 'not_configured' ? 'alert-error' : 'alert-warning'}">
        {healthReasonText(health.reason)}
      </div>
    {/if}
    <dl class="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
      <div>
        <dt class="text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Index</dt>
        <dd class="text-[var(--ellmgate-text)]">Ellmgate search index</dd>
      </div>
      <div>
        <dt class="text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Last checked</dt>
        <dd class="font-mono text-xs tabular-nums text-[var(--ellmgate-text)]">{new Date(health.checkedAt).toLocaleString()}</dd>
      </div>
    </dl>
    {#if health.status !== "not_configured"}
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {#each CATEGORY_LABELS as category (category.id)}
          {@const detail = health.categories[category.id]}
          <div class="rounded-lg border border-[var(--ellmgate-border)] p-3 space-y-1">
            <div class="flex items-center justify-between gap-2">
              <span class="text-sm font-medium text-[var(--ellmgate-text)]">{category.label}</span>
              <span class="text-xs tabular-nums text-[var(--ellmgate-text-secondary)]">{detail.enabled.length} engines</span>
            </div>
            {#if detail.recentlyUnresponsive.length > 0}
              <p class="text-xs text-[var(--ellmgate-text-secondary)]">
                Recently not responding:
                <span class="font-mono text-[var(--ellmgate-text)]">{detail.recentlyUnresponsive.join(", ")}</span>
              </p>
            {:else}
              <p class="text-xs text-[var(--ellmgate-text-secondary)]">All engines responding.</p>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
  {/if}
</div>
