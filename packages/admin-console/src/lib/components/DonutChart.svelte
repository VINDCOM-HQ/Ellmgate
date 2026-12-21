<script lang="ts" generics="Key extends string">
  type Segment = {
    key: Key
    label: string
    value: number
    color: string
    detail?: string
    selectable?: boolean
  }

  let {
    segments,
    centerValue,
    centerLabel,
    ariaLabel,
    formatValue = (value: number) => value.toLocaleString(),
    selectedKey = null,
    onSelect,
  }: {
    segments: readonly Segment[]
    centerValue: string
    centerLabel: string
    ariaLabel: string
    formatValue?: (value: number) => string
    selectedKey?: Key | null
    onSelect?: (key: Key) => void
  } = $props()

  const RADIUS = 38
  const STROKE = 11
  const CIRCUMFERENCE = 2 * Math.PI * RADIUS

  const visible = $derived(segments.filter((segment) => segment.value > 0))
  const total = $derived(visible.reduce((sum, segment) => sum + segment.value, 0))
  const gap = $derived(visible.length > 1 ? 1.6 : 0)

  const arcs = $derived.by(() => {
    let offset = 0
    return visible.map((segment) => {
      const share = total > 0 ? segment.value / total : 0
      const length = Math.max(share * CIRCUMFERENCE - gap, 0.5)
      const arc = { ...segment, share, length, offset }
      offset += share * CIRCUMFERENCE
      return arc
    })
  })

  let hovered = $state<Key | null>(null)
  const focusKey = $derived(hovered ?? selectedKey)

  function percent(share: number): string {
    if (share > 0 && share < 0.01) return "<1%"
    return `${Math.round(share * 100)}%`
  }

  function activate(segment: Segment): void {
    if (segment.selectable === false || !onSelect) return
    onSelect(segment.key)
  }
</script>

{#snippet rowContent(arc: (typeof arcs)[number])}
  <span class="donut-swatch" style="background: {arc.color}" aria-hidden="true"></span>
  <span class="donut-legend-label">{arc.label}</span>
  <span class="donut-legend-value">{formatValue(arc.value)}</span>
  <span class="donut-legend-share">{percent(arc.share)}</span>
  <span class="donut-legend-bar" aria-hidden="true">
    <span style="width: {Math.max(arc.share * 100, 2)}%; background: {arc.color}"></span>
  </span>
{/snippet}

<div class="donut" role="group" aria-label={ariaLabel} onmouseleave={() => (hovered = null)}>
  <div class="donut-figure">
    <svg viewBox="0 0 100 100" class="h-full w-full -rotate-90" aria-hidden="true">
      <circle cx="50" cy="50" r={RADIUS} fill="none" class="donut-track" stroke-width={STROKE} />
      {#each arcs as arc (arc.key)}
        <circle
          cx="50"
          cy="50"
          r={RADIUS}
          fill="none"
          stroke-linecap="butt"
          class="donut-arc"
          class:donut-arc-dim={focusKey !== null && focusKey !== arc.key}
          class:donut-arc-focus={focusKey === arc.key}
          style="stroke: {arc.color}; stroke-dasharray: {arc.length} {CIRCUMFERENCE}; stroke-dashoffset: {-arc.offset}"
          stroke-width={STROKE}
        />
      {/each}
    </svg>
    <div class="donut-center">
      <span class="donut-center-value">{centerValue}</span>
      <span class="donut-center-label">{centerLabel}</span>
    </div>
  </div>

  <ul class="donut-legend">
    {#each arcs as arc (arc.key)}
      <li>
        {#if onSelect && arc.selectable !== false}
          <button
            type="button"
            class="donut-legend-row"
            class:donut-legend-row-active={focusKey === arc.key}
            aria-label="{arc.label}: {formatValue(arc.value)}, {percent(arc.share)}. Show only {arc.label}"
            title={arc.detail}
            onclick={() => activate(arc)}
            onmouseenter={() => (hovered = arc.key)}
            onfocus={() => (hovered = arc.key)}
            onblur={() => (hovered = null)}
          >
            {@render rowContent(arc)}
          </button>
        {:else}
          <div class="donut-legend-row" class:donut-legend-row-active={focusKey === arc.key} title={arc.detail}>
            {@render rowContent(arc)}
          </div>
        {/if}
      </li>
    {/each}
  </ul>
</div>
