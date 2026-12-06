<script lang="ts">
  import type { GettingStartedSummary } from "#lib/getting-started/tasks.ts"

  let {
    summary,
    loading = false,
  }: {
    summary: GettingStartedSummary
    loading?: boolean
  } = $props()

  const requiredPercent = $derived(
    summary.requiredTotal > 0 ? Math.round((summary.requiredComplete / summary.requiredTotal) * 100) : 0,
  )

  const overallPercent = $derived(
    summary.total > 0 ? Math.round((summary.complete / summary.total) * 100) : 0,
  )

  const showOverall = $derived(summary.total > summary.requiredTotal)
</script>

<div
  class="flex items-center gap-4 rounded-xl border border-slate-200 bg-white/80 p-4 shadow-sm backdrop-blur-sm dark:border-slate-700/80 dark:bg-slate-800/80"
  role="status"
  aria-label="{requiredPercent}% of required setup tasks complete"
>
  <div class="relative shrink-0" style="width: 3.5rem; height: 3.5rem">
    <svg viewBox="0 0 36 36" class="h-full w-full -rotate-90" aria-hidden="true">
      <circle
        cx="18"
        cy="18"
        r="15.5"
        fill="none"
        class="stroke-slate-200 dark:stroke-slate-700"
        stroke-width="3"
      />
      <circle
        cx="18"
        cy="18"
        r="15.5"
        fill="none"
        stroke="var(--ellmgate-primary)"
        stroke-width="3"
        stroke-linecap="round"
        pathLength="100"
        stroke-dasharray="{requiredPercent} 100"
        class="transition-all duration-500 ease-out"
      />
    </svg>
    <span
      class="absolute inset-0 flex items-center justify-center text-sm font-bold tabular-nums text-[var(--ellmgate-text)]"
    >
      {requiredPercent}%
    </span>
  </div>

  <div class="min-w-0 flex-1">
    <p class="text-sm font-semibold text-[var(--ellmgate-text)]">Setup progress</p>
    <p class="mt-0.5 text-xs text-[var(--ellmgate-text-secondary)]">
      {summary.requiredComplete} of {summary.requiredTotal} required tasks complete
      {#if loading}
        <span class="text-slate-400"> · updating…</span>
      {/if}
    </p>
    {#if showOverall}
      <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">
        {summary.complete} of {summary.total} total ({overallPercent}%)
      </p>
    {/if}
    <div class="mt-2.5 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700/60">
      <div
        class="h-full rounded-full bg-[var(--ellmgate-primary)] transition-all duration-500 ease-out"
        style="width: {requiredPercent}%"
      ></div>
    </div>
  </div>
</div>
