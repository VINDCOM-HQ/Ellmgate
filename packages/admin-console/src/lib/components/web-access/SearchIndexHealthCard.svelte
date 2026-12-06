<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { onMount } from "svelte"
  import { RefreshCw } from "@lucide/svelte"
  import { healthBadge, healthLabel, healthReasonText, type HealthReasonCode } from "./web-access-display"

  interface CategoryHealth {
    enabled: string[]
    recentlyUnresponsive: string[]
  }

  interface HealthReport {
    status: "ok" | "degraded" | "down" | "not_configured"
    checkedAt: string
    categories: Record<"general" | "news" | "it" | "science", CategoryHealth>
    reason: HealthReasonCode | null
  }

  interface HealthUnavailable {
    status: "unavailable"
    reason: HealthReasonCode
    checkedAt: string
  }

  type Health = HealthReport | HealthUnavailable

  const CATEGORY_LABELS = [
    { id: "general", label: "General" },
    { id: "news", label: "News" },
    { id: "it", label: "IT" },
    { id: "science", label: "Science" },
  ] as const

  let health: Health | null = $state(null)
  let loading = $state(true)

  async function load() {
    loading = true
    try {
      const response = await consoleFetch("/api/v1/web-search/health")
      if (!response.ok) {
        health = { status: "unavailable", reason: "request_failed", checkedAt: new Date().toISOString() }
        return
      }
      const body = await response.json()
      health = body.data
    } catch {
      health = { status: "unavailable", reason: "request_failed", checkedAt: new Date().toISOString() }
    } finally {
      loading = false
    }
  }

  onMount(() => {
    void load()
  })
</script>

<div class="card p-6 space-y-4">
  <div class="flex items-start justify-between gap-4">
    <div>
      <div class="flex items-center gap-2">
        <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Search index health</h2>
        {#if health}
          <span class="badge {healthBadge(health.status)}">{healthLabel(health.status)}</span>
        {/if}
      </div>
      <p class="text-sm text-[var(--ellmgate-text-secondary)] mt-0.5">
        The gateway checks the search index and the public engines it relies on. No real search is run to check.
      </p>
    </div>
    <button class="icon-btn" onclick={() => load()} disabled={loading} aria-label="Check search index health again" title="Check again">
      <RefreshCw class="h-4 w-4" strokeWidth={1.75} />
    </button>
  </div>

  {#if loading && !health}
    <p class="text-sm text-[var(--ellmgate-text-secondary)]">Checking the search index…</p>
  {:else if health && health.status === "unavailable"}
    <div class="alert-warning rounded-lg border px-4 py-3 text-sm">{healthReasonText(health.reason)}</div>
  {:else if health}
    {#if health.reason}
      <div class="{health.status === 'down' ? 'alert-error' : 'alert-warning'} rounded-lg border px-4 py-3 text-sm">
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
        {#each CATEGORY_LABELS as category}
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
