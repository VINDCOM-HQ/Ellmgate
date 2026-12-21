<script lang="ts">
  import { formatCost, formatTokens } from "#lib/utils/usage-metrics.ts"
  import { reservationSourceLabel } from "./reservation-report.ts"
  import type { ReservationHealth } from "./usage-types.ts"

  let { reservations }: { reservations: readonly ReservationHealth[] } = $props()

  const cell = "px-4 py-2 font-mono text-xs tabular-nums"
</script>

<section class="card mt-4 overflow-hidden" aria-labelledby="usage-reservations-title" data-testid="usage-reservations">
  <header class="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-[var(--ellmgate-border)] px-4 py-3">
    <h2 id="usage-reservations-title" class="text-sm font-semibold text-[var(--ellmgate-text)]">Pending reservations</h2>
    <span class="text-xs text-[var(--ellmgate-text-secondary)]">Last 30 days · held until usage is reported; not in the totals below</span>
  </header>
  <div class="overflow-x-auto">
    <table class="data-table w-full text-left text-sm">
      <thead>
        <tr>
          <th class="px-4 py-2">Held for</th>
          <th class="px-4 py-2">Requests</th>
          <th class="px-4 py-2">Tokens</th>
          <th class="px-4 py-2" title="Known reserved cost; unpriced requests are counted separately">Known cost</th>
          <th class="px-4 py-2">Unpriced</th>
          <th class="px-4 py-2">Oldest</th>
        </tr>
      </thead>
      <tbody>
        {#each reservations as item (item.kind)}
          <tr>
            <td class="px-4 py-2 text-[var(--ellmgate-text)]">{reservationSourceLabel(item.kind)}</td>
            <td class={cell}>{item.heldCount.toLocaleString()}</td>
            <td class={cell}>{formatTokens(item.heldTokens)}</td>
            <td class={cell}>{formatCost(item.heldCostMicroCents)}</td>
            <td class={cell}>{item.unpricedHeldCount.toLocaleString()}</td>
            <td class={cell}>{item.oldestHeldAt ? new Date(item.oldestHeldAt).toLocaleString() : "—"}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
</section>
