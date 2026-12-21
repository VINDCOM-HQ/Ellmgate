<script lang="ts">
  import { Monitor } from "@lucide/svelte"
  import type { AgentFleetSummary } from "#lib/utils/agent-fleet-status.ts"
  import { fleetSegmentPercent } from "#lib/utils/agent-fleet-status.ts"

  let {
    summary = null as AgentFleetSummary | null,
    loading = false,
  }: {
    summary?: AgentFleetSummary | null
    loading?: boolean
  } = $props()

  const onlineWidth = $derived(summary ? fleetSegmentPercent(summary.online, summary.total) : 0)
  const staleWidth = $derived(summary ? fleetSegmentPercent(summary.stale, summary.total) : 0)
  const offlineWidth = $derived(summary ? fleetSegmentPercent(summary.offline, summary.total) : 0)
</script>

<div class="flex flex-col h-full">
  <div class="flex items-baseline gap-2 mb-1">
    <p class="text-3xl font-bold tabular-nums text-[var(--ellmgate-text)]">
      {loading ? "–" : String(summary?.online ?? 0)}
    </p>
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">online now</p>
  </div>

  {#if loading}
    <div class="mb-4 h-4 w-48 animate-pulse rounded bg-[color-mix(in_srgb,var(--ellmgate-text)_10%,transparent)]"></div>
    <div class="flex-1 min-h-[120px] rounded-lg bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))]/50 animate-pulse"></div>
  {:else if !summary || summary.total === 0}
    <div class="flex flex-1 min-h-[120px] flex-col items-center justify-center rounded-lg border border-dashed border-[var(--ellmgate-border)] text-center px-4">
      <Monitor class="h-8 w-8 text-[var(--ellmgate-text-secondary)] mb-2" />
      <p class="text-sm text-[var(--ellmgate-text-secondary)]">No agents registered yet</p>
      <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Agents appear after their first heartbeat</p>
    </div>
  {:else}
    <p class="mb-4 text-xs text-[var(--ellmgate-text-secondary)]">
      {summary.online} of {summary.total} registered
      <span class="text-[var(--ellmgate-text-secondary)]">·</span>
      {summary.utilizationPercent}% online
    </p>

    <div
      class="mb-5 flex h-2.5 w-full overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))]"
      role="img"
      aria-label="Fleet status: {summary.online} online, {summary.stale} stale, {summary.offline} offline"
    >
      {#if onlineWidth > 0}
        <span class="bg-[var(--ellmgate-success)]" style="width: {onlineWidth}%"></span>
      {/if}
      {#if staleWidth > 0}
        <span class="bg-[var(--ellmgate-warning)]" style="width: {staleWidth}%"></span>
      {/if}
      {#if offlineWidth > 0}
        <span class="bg-[color-mix(in_srgb,var(--ellmgate-text-secondary)_55%,transparent)]" style="width: {offlineWidth}%"></span>
      {/if}
    </div>

    <div class="space-y-2.5">
      <div class="flex items-center justify-between text-sm">
        <span class="flex items-center gap-2 text-[var(--ellmgate-text-secondary)]">
          <span class="status-dot" data-tone="green" aria-hidden="true"></span>
          Online
        </span>
        <span class="font-medium tabular-nums text-[var(--ellmgate-text)]">{summary.online}</span>
      </div>
      <div class="flex items-center justify-between text-sm">
        <span class="flex items-center gap-2 text-[var(--ellmgate-text-secondary)]">
          <span class="status-dot" data-tone="amber" aria-hidden="true"></span>
          Stale
        </span>
        <span class="font-medium tabular-nums text-[var(--ellmgate-text)]">{summary.stale}</span>
      </div>
      <div class="flex items-center justify-between text-sm">
        <span class="flex items-center gap-2 text-[var(--ellmgate-text-secondary)]">
          <span class="status-dot" aria-hidden="true"></span>
          Offline
        </span>
        <span class="font-medium tabular-nums text-[var(--ellmgate-text)]">{summary.offline}</span>
      </div>
    </div>
  {/if}
</div>
