<script lang="ts">
  import type { Snippet } from "svelte"
  import { cn } from "#lib/utils.ts"

  let {
    label = "",
    value = "",
    icon,
    trend,
    glass = false,
    href = "",
    sparklineData,
    sparklineColor,
    class: className = "",
    children,
  }: {
    label?: string
    value?: string | number
    icon?: Snippet
    trend?: { direction: "up" | "down" | "neutral"; value: string }
    glass?: boolean
    href?: string
    sparklineData?: number[]
    sparklineColor?: string
    class?: string
    children?: Snippet
  } = $props()

  const trendColors = {
    up: "text-[var(--ellmgate-success)]",
    down: "text-[var(--ellmgate-error)]",
    neutral: "text-[var(--ellmgate-text-secondary)]",
  }

  const trendIcons = {
    up: "↑",
    down: "↓",
    neutral: "→",
  }
</script>

<svelte:element
  this={href ? "a" : "div"}
  href={href || undefined}
  class={cn(
    "relative overflow-hidden p-5 rounded-xl transition-all duration-200",
    glass ? "glass-card" : "card",
    "gradient-border",
    href && "cursor-pointer hover:shadow-md",
    className,
  )}
>
  <div class="flex items-start justify-between gap-3">
    <div class="flex-1 min-w-0">
      <p class="text-xs font-medium uppercase tracking-wider text-[var(--ellmgate-text-secondary)] mb-1.5">
        {label}
      </p>
      <p class="text-2xl font-bold text-[var(--ellmgate-text)] tabular-nums">
        {value}
      </p>
      {#if trend}
        <p class="text-xs mt-1.5 {trendColors[trend.direction]}">
          <span class="font-medium">{trendIcons[trend.direction]} {trend.value}</span>
        </p>
      {/if}
      {#if children}
        <div class="mt-1.5">{@render children()}</div>
      {/if}
    </div>
    {#if icon}
      <div class="flex-shrink-0 w-10 h-10 rounded-lg flex items-center justify-center bg-[color-mix(in_srgb,var(--ellmgate-text)_8%,transparent)]">
        {@render icon()}
      </div>
    {/if}
  </div>

  {#if sparklineData && sparklineData.length >= 2}
    <div class="mt-3 -mx-5 -mb-5 px-5 pb-1">
      {#await import("./SparklineChart.svelte") then { default: SparklineChart }}
        <SparklineChart
          data={sparklineData}
          height={36}
          color={sparklineColor || "var(--ellmgate-primary)"}
          fillOpacity={0.1}
        />
      {/await}
    </div>
  {/if}
</svelte:element>
