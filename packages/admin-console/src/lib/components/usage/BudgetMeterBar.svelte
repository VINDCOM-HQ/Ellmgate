<script lang="ts">
  import type { BudgetMeter } from "#lib/gateway-budget-view.ts"

  let { meter, compact = false }: { meter: BudgetMeter; compact?: boolean } = $props()

  const valueText = $derived(meter.used === null ? `Limit ${meter.limit}` : `${meter.used} of ${meter.limit}`)
</script>

<div class="budget-meter" data-compact={compact}>
  <div class="budget-meter-head">
    <span class="budget-meter-label">{meter.label}</span>
    <span class="budget-meter-value">
      {#if meter.used === null}
        <span class="budget-meter-muted">limit</span> {meter.limit}
      {:else}
        {meter.used} <span class="budget-meter-muted">/ {meter.limit}</span>
      {/if}
    </span>
  </div>
  {#if meter.percent !== null}
    <div
      class="budget-meter-track"
      role="meter"
      aria-label={meter.label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={meter.fill}
      aria-valuetext={`${valueText}, ${meter.percent}%`}
    >
      <span class="budget-meter-fill" data-tone={meter.tone} style:width="{meter.fill}%"></span>
    </div>
  {/if}
</div>

<style>
  .budget-meter {
    display: grid;
    gap: 0.3rem;
    min-width: 0;
  }

  .budget-meter-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.5rem;
    font-size: 0.75rem;
  }

  .budget-meter-label {
    color: var(--ellmgate-text-secondary);
  }

  .budget-meter-value {
    font-family: var(--ellmgate-font-mono);
    font-variant-numeric: tabular-nums;
    color: var(--ellmgate-text);
    white-space: nowrap;
  }

  .budget-meter-muted {
    color: var(--ellmgate-text-secondary);
  }

  .budget-meter-track {
    position: relative;
    height: 0.375rem;
    overflow: hidden;
    border-radius: 999px;
    background: color-mix(in srgb, var(--ellmgate-text-secondary) 16%, transparent);
  }

  .budget-meter[data-compact="false"] .budget-meter-track {
    height: 0.5rem;
  }

  .budget-meter-fill {
    position: absolute;
    inset: 0 auto 0 0;
    border-radius: inherit;
    background: var(--ellmgate-primary);
    transition: width 0.4s var(--ease-out-quint, ease-out);
  }

  .budget-meter-fill[data-tone="near"] {
    background: var(--ellmgate-warning);
  }

  .budget-meter-fill[data-tone="over"] {
    background: var(--ellmgate-error);
  }

  @media (prefers-reduced-motion: reduce) {
    .budget-meter-fill {
      transition: none;
    }
  }
</style>
