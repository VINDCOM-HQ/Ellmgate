<script lang="ts">
  import type { FleetTone } from "#lib/agent-fleet-view.ts"

  let {
    label,
    count,
    tone,
    pressed,
    description = "",
    testid = undefined,
    onclick,
  }: {
    label: string
    count: number
    tone: FleetTone
    pressed: boolean
    description?: string
    testid?: string
    onclick: () => void
  } = $props()
</script>

<button
  type="button"
  class="chip-toggle fleet-chip {pressed ? 'chip-toggle-active' : ''}"
  data-empty={count === 0 ? "true" : undefined}
  aria-pressed={pressed}
  title={description || undefined}
  {onclick}
>
  <span class="status-dot" data-tone={tone} aria-hidden="true"></span>
  <span class="whitespace-nowrap">{label}</span>
  <span class="fleet-chip-count font-mono tabular-nums" data-testid={testid}>{count}</span>
</button>

<style>
  .fleet-chip {
    color: var(--ellmgate-text);
  }

  .fleet-chip[data-empty="true"]:not([aria-pressed="true"]) {
    color: var(--ellmgate-text-secondary);
  }

  .fleet-chip[aria-pressed="true"] {
    border-color: var(--ellmgate-primary);
    background: color-mix(in srgb, var(--ellmgate-primary) 16%, transparent);
    box-shadow: inset 0 0 0 1px var(--ellmgate-primary);
  }

  .fleet-chip-count {
    margin-left: 0.125rem;
    color: var(--ellmgate-text-secondary);
  }

  .fleet-chip:not([data-empty="true"]) .fleet-chip-count {
    color: var(--ellmgate-text);
    font-weight: 600;
  }
</style>
