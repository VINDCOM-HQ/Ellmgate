<script lang="ts">
  let {
    data = [] as number[],
    height = 48,
    color = "var(--ellmgate-primary)",
    fillOpacity = 0.15,
    class: className = "",
  }: {
    data?: number[]
    height?: number
    color?: string
    fillOpacity?: number
    class?: string
  } = $props()

  const points = $derived.by(() => {
    if (data.length < 2) return []
    const min = Math.min(...data)
    const max = Math.max(...data)
    const range = max - min || 1
    return data.map((v, i) => ({
      x: (i / (data.length - 1)) * 100,
      y: 100 - ((v - min) / range) * 80 - 10,
    }))
  })

  const linePath = $derived(
    points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" "),
  )

  const areaPath = $derived(
    linePath ? `${linePath} L100,100 L0,100 Z` : "",
  )

  const gradientId = $derived(`sparkline-${Math.random().toString(36).slice(2, 8)}`)
</script>

{#if data.length >= 2}
  <svg
    viewBox="0 0 100 100"
    preserveAspectRatio="none"
    {height}
    class="w-full {className}"
    role="img"
    aria-label="Sparkline chart"
  >
    <defs>
      <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color={color} stop-opacity={fillOpacity} />
        <stop offset="100%" stop-color={color} stop-opacity="0" />
      </linearGradient>
    </defs>
    <path d={areaPath} fill="url(#{gradientId})" />
    <path
      d={linePath}
      fill="none"
      stroke={color}
      stroke-width="2"
      vector-effect="non-scaling-stroke"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
{/if}
