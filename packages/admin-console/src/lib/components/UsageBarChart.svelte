<script lang="ts">
  import DonutChart from "#lib/components/DonutChart.svelte"
  import type { UsageDayRow } from "#lib/utils/usage-metrics.ts"
  import { formatCost, formatTokens, totalTokensFromRow } from "#lib/utils/usage-metrics.ts"
  import {
    TOKEN_STACK_SEGMENTS,
    barHeightPercent,
    buildBarHoverDetail,
    buildLineChartPoints,
    aggregateTokenSegmentTotals,
    CHART_HEIGHT_PX,
    chartAriaLabelForType,
    currentPeriodSummaryLabel,
    formatChartDateForView,
    formatChartRangeLabel,
    formatDaySummary,
    isCurrentPeriodIsoDate,
    lineAreaPathFromPoints,
    linePathFromPoints,
    prepareDashboardUsageChartRows,
    segmentHeightWithinBarPercent,
    stackSegmentValue,
    type DashboardUsageChartType,
    type DashboardUsageView,
    type TokenStackKey,
    xAxisLabelsForRange,
    xLabelPositionPercent,
    yAxisTickValues,
  } from "#lib/utils/usage-chart.ts"

  let {
    rows = [] as UsageDayRow[],
    from,
    to,
    loading = false,
    title,
    view = "month" as DashboardUsageView,
    chartType = "bar" as DashboardUsageChartType,
  }: {
    rows?: UsageDayRow[]
    from?: string
    to?: string
    loading?: boolean
    title?: string
    view?: DashboardUsageView
    chartType?: DashboardUsageChartType
  } = $props()

  const chartRows = $derived(from && to ? prepareDashboardUsageChartRows(rows, view, from, to) : rows)
  const hasRange = $derived(Boolean(from && to))
  const maxTokens = $derived(
    chartRows.length > 0 ? Math.max(...chartRows.map(totalTokensFromRow), 1) : 1,
  )
  const yTicks = $derived(yAxisTickValues(maxTokens))
  const xLabels = $derived(xAxisLabelsForRange(chartRows.map((row) => row.date), 8, new Date(), view))
  const linePoints = $derived(buildLineChartPoints(chartRows, maxTokens, view))
  const linePath = $derived(linePathFromPoints(linePoints))
  const lineAreaPath = $derived(lineAreaPathFromPoints(linePoints))
  const pieSegments = $derived(
    aggregateTokenSegmentTotals(chartRows).map((segment) => ({
      key: segment.key,
      label: segment.label,
      value: segment.tokens,
      color: segment.strokeColor,
    })),
  )
  const pieTotalTokens = $derived(pieSegments.reduce((sum, segment) => sum + segment.value, 0))
  const rangeHasUsage = $derived(chartRows.some((row) => totalTokensFromRow(row) > 0))
  const currentPeriodRow = $derived(
    chartRows.find((row) => isCurrentPeriodIsoDate(row.date, view)) ?? null,
  )
  const singleDayInRange = $derived(hasRange && from === to && chartRows.length === 1)
  const lineGradientId = $derived(`usage-line-${Math.random().toString(36).slice(2, 8)}`)

  let hoveredBarIndex = $state<number | null>(null)
  let hoveredSegmentKey = $state<TokenStackKey | null>(null)
  let hoveredLineIndex = $state<number | null>(null)

  const hoveredDetail = $derived(
    hoveredBarIndex === null ? null : buildBarHoverDetail(chartRows[hoveredBarIndex], new Date(), view),
  )

  const hoveredLinePoint = $derived(
    hoveredLineIndex === null ? null : linePoints[hoveredLineIndex] ?? null,
  )

  function setHoveredBar(index: number) {
    hoveredBarIndex = index
  }

  function clearHoveredBar() {
    hoveredBarIndex = null
    hoveredSegmentKey = null
  }

  function setHoveredSegment(index: number, key: TokenStackKey) {
    hoveredBarIndex = index
    hoveredSegmentKey = key
  }

  function clearLineHover() {
    hoveredLineIndex = null
  }

</script>

{#if title}
  <h3 class="mb-1 text-sm font-medium text-[var(--ellmgate-text)]">{title}</h3>
{/if}

{#if loading}
  <div class="flex gap-3">
    <div class="w-10 shrink-0 animate-pulse rounded bg-[color-mix(in_srgb,var(--ellmgate-text)_10%,transparent)]" style="height: {CHART_HEIGHT_PX}px"></div>
    <div class="flex flex-1 items-end gap-1 animate-pulse" style="height: {CHART_HEIGHT_PX}px">
      {#each [35, 55, 40, 70, 45, 60, 50, 80, 55, 65, 48, 72] as heightPct}
        <div class="flex-1 rounded-t bg-[color-mix(in_srgb,var(--ellmgate-text)_10%,transparent)]" style="height: {heightPct}%"></div>
      {/each}
    </div>
  </div>
{:else if chartRows.length === 0}
  <div
    class="flex items-center justify-center rounded-lg border border-dashed border-[var(--ellmgate-border)] text-sm text-[var(--ellmgate-text-secondary)]"
    style="height: {CHART_HEIGHT_PX}px"
  >
    No usage data for this period.
  </div>
{:else}
  {#if chartType === "pie"}
    <p class="mb-3 text-xs text-[var(--ellmgate-text-secondary)]">
      <span class="font-medium text-[var(--ellmgate-text)]">Token mix for selected period</span>
      {#if pieTotalTokens > 0}
        · {formatTokens(pieTotalTokens)} total
      {:else}
        · No usage recorded in this range yet
      {/if}
    </p>
  {:else if singleDayInRange && chartRows[0]}
    <p class="mb-3 text-xs text-[var(--ellmgate-text-secondary)]">
      <span class="font-medium text-[var(--ellmgate-text)]">{formatChartDateForView(chartRows[0].date, view)}</span>
      · {formatDaySummary(chartRows[0])}
    </p>
  {:else if hasRange && from && to}
    <p class="mb-3 text-xs text-[var(--ellmgate-text-secondary)]">
      <span class="font-medium text-[var(--ellmgate-text)]">
        {formatChartRangeLabel(from, to, view)}
      </span>
      {#if currentPeriodRow && totalTokensFromRow(currentPeriodRow) > 0}
        · {currentPeriodSummaryLabel(view)}: {formatDaySummary(currentPeriodRow)}
      {:else if !rangeHasUsage}
        · No usage recorded in this range yet
      {/if}
    </p>
  {/if}

  <div class="mb-3 flex flex-wrap gap-x-4 gap-y-1" class:hidden={chartType === "pie"}>
    {#each TOKEN_STACK_SEGMENTS as segment}
      <span class="inline-flex items-center gap-1.5 text-[10px] text-[var(--ellmgate-text-secondary)]">
        <span class="h-2 w-2 rounded-sm {segment.colorClass}"></span>
        {segment.label}
      </span>
    {/each}
  </div>

  {#if chartType === "pie"}
    {#if pieTotalTokens === 0}
      <div
        class="flex items-center justify-center rounded-lg border border-dashed border-[var(--ellmgate-border)] text-sm text-[var(--ellmgate-text-secondary)]"
        style="height: {CHART_HEIGHT_PX}px"
      >
        No usage recorded in this range yet.
      </div>
    {:else}
      <DonutChart
        segments={pieSegments}
        centerValue={formatTokens(pieTotalTokens)}
        centerLabel="tokens"
        ariaLabel={chartAriaLabelForType(chartType, view)}
        formatValue={formatTokens}
      />
    {/if}
  {:else}
    <div class="flex gap-2">
      <div
        class="flex w-10 shrink-0 flex-col justify-between py-0.5 text-right text-[10px] tabular-nums text-[var(--ellmgate-text-secondary)]"
        style="height: {CHART_HEIGHT_PX}px"
        aria-hidden="true"
      >
        {#each yTicks as tick}
          <span>{formatTokens(tick)}</span>
        {/each}
      </div>

      <div class="min-w-0 flex-1">
        <div
          class="relative border-b border-l border-[var(--ellmgate-border)]"
          style="height: {CHART_HEIGHT_PX}px"
          role="img"
          aria-label={chartAriaLabelForType(chartType, view)}
        >
          <div class="pointer-events-none absolute inset-0 flex flex-col justify-between px-1">
            {#each yTicks as _, index}
              {#if index > 0}
                <div class="border-t border-dashed border-[var(--ellmgate-border)]"></div>
              {/if}
            {/each}
          </div>

          {#if chartType === "line"}
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" class="absolute inset-0 h-full w-full px-1 pb-px">
              <defs>
                <linearGradient id={lineGradientId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" style="stop-color: var(--ellmgate-accent)" stop-opacity="0.25" />
                  <stop offset="100%" style="stop-color: var(--ellmgate-accent)" stop-opacity="0" />
                </linearGradient>
              </defs>
              {#if lineAreaPath}
                <path d={lineAreaPath} fill="url(#{lineGradientId})" />
              {/if}
              {#if linePath}
                <path
                  d={linePath}
                  fill="none"
                  style="stroke: var(--ellmgate-accent)"
                  stroke-width="2"
                  vector-effect="non-scaling-stroke"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              {/if}
            </svg>

            {#if hoveredLinePoint}
              <div
                class="pointer-events-none absolute z-20 mb-2 -translate-x-1/2 rounded-lg border border-[var(--ellmgate-border)] bg-[var(--ellmgate-surface)] px-3 py-2 text-xs shadow-lg"
                style="left: {hoveredLinePoint.xPercent}%; bottom: calc(100% - {hoveredLinePoint.yPercent}%);"
                role="tooltip"
              >
                <p class="font-medium text-[var(--ellmgate-text)]">{hoveredLinePoint.label}</p>
                <p class="mt-1 tabular-nums text-[var(--ellmgate-text-secondary)]">
                  {formatTokens(hoveredLinePoint.tokens)} tokens
                </p>
              </div>
            {/if}

            <div class="absolute inset-0 px-1 pb-px">
              {#each linePoints as point}
                {#if point.tokens > 0}
                  <button
                    type="button"
                    class="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--ellmgate-surface)] bg-[var(--ellmgate-primary)] shadow-sm transition-transform"
                    class:scale-125={hoveredLineIndex === point.index}
                    style="left: {point.xPercent}%; top: {point.yPercent}%;"
                    aria-label="{point.label}: {formatTokens(point.tokens)} tokens"
                    onmouseenter={() => { hoveredLineIndex = point.index }}
                    onmouseleave={clearLineHover}
                    onfocus={() => { hoveredLineIndex = point.index }}
                    onblur={clearLineHover}
                  ></button>
                {/if}
              {/each}
            </div>
          {:else}
            <div
              class="absolute inset-0 grid px-1 pb-px"
              style="grid-template-columns: repeat({chartRows.length}, minmax(0, 1fr)); gap: 1px;"
            >
              {#if hoveredDetail && hoveredBarIndex !== null}
                <div
                  class="pointer-events-none absolute bottom-full z-20 mb-2 -translate-x-1/2"
                  style="left: {xLabelPositionPercent(hoveredBarIndex, chartRows.length)}%"
                >
                  <div
                    class="min-w-[200px] rounded-lg border border-[var(--ellmgate-border)] bg-[var(--ellmgate-surface)] px-3 py-2.5 text-xs shadow-lg"
                    role="tooltip"
                  >
                    <div class="flex items-center gap-2">
                      <p class="font-medium text-[var(--ellmgate-text)]">{hoveredDetail.dateLabel}</p>
                      {#if hoveredDetail.isToday}
                        <span class="rounded bg-[color-mix(in_srgb,var(--ellmgate-primary)_15%,transparent)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ellmgate-primary)]">
                          {currentPeriodSummaryLabel(view)}
                        </span>
                      {/if}
                    </div>
                    {#if hoveredDetail.hasUsage}
                      <p class="mt-1 tabular-nums text-[var(--ellmgate-text-secondary)]">
                        {formatTokens(hoveredDetail.totalTokens)} tokens · {formatCost(hoveredDetail.costMicroCents)} known cost · {hoveredDetail.requestCount.toLocaleString()} requests
                      </p>
                      <p class="text-xs text-[var(--ellmgate-text-secondary)]">{hoveredDetail.unpricedRequestCount} unpriced requests; {hoveredDetail.estimatedRequestCount} with estimated tokens.</p>
                      <ul class="mt-2 space-y-1 border-t border-[var(--ellmgate-border)] pt-2">
                        {#each hoveredDetail.segments as line}
                          <li
                            class="flex items-center justify-between gap-3 tabular-nums {hoveredSegmentKey === line.key ? 'text-[var(--ellmgate-text)]' : 'text-[var(--ellmgate-text-secondary)]'}"
                            class:font-semibold={hoveredSegmentKey === line.key}
                          >
                            <span class="inline-flex items-center gap-1.5">
                              <span class="h-2 w-2 shrink-0 rounded-sm {line.colorClass}"></span>
                              {line.label}
                            </span>
                            <span>{formatTokens(line.tokens)} ({line.sharePercent}%)</span>
                          </li>
                        {/each}
                      </ul>
                    {:else}
                      <p class="mt-1 text-[var(--ellmgate-text-secondary)]">No usage recorded</p>
                    {/if}
                  </div>
                </div>
              {/if}

              {#each chartRows as row, index}
                {@const isCurrentPeriod = isCurrentPeriodIsoDate(row.date, view)}
                {@const hasUsage = totalTokensFromRow(row) > 0}
                <div
                  class="flex h-full min-w-0 cursor-crosshair flex-col justify-end {hoveredBarIndex === index ? 'bg-[color-mix(in_srgb,var(--ellmgate-text)_5%,transparent)]' : ''}"
                  class:ring-1={isCurrentPeriod}
                  class:chart-accent-ring={isCurrentPeriod}
                  class:ring-inset={isCurrentPeriod}
                  class:rounded-t={isCurrentPeriod}
                  onmouseenter={() => setHoveredBar(index)}
                  onmouseleave={clearHoveredBar}
                  onfocus={() => setHoveredBar(index)}
                  onblur={clearHoveredBar}
                  tabindex="0"
                  role="button"
                  aria-label="{formatChartDateForView(row.date, view)}: {hasUsage ? formatDaySummary(row) : 'no usage'}"
                >
                  {#if hasUsage}
                    <div
                      class="flex w-full flex-col justify-end overflow-hidden rounded-t"
                      style="height: {barHeightPercent(row, maxTokens)}%"
                    >
                      {#each TOKEN_STACK_SEGMENTS as segment}
                        {#if stackSegmentValue(row, segment.key) > 0}
                          <div
                            class="{segment.colorClass} transition-opacity"
                            class:opacity-100={hoveredBarIndex === index && (hoveredSegmentKey === null || hoveredSegmentKey === segment.key)}
                            class:opacity-40={hoveredBarIndex === index && hoveredSegmentKey !== null && hoveredSegmentKey !== segment.key}
                            class:hover:opacity-90={hoveredBarIndex !== index}
                            style="height: {segmentHeightWithinBarPercent(row, segment.key)}%"
                            role="presentation"
                            onmouseenter={() => setHoveredSegment(index, segment.key)}
                          ></div>
                        {/if}
                      {/each}
                    </div>
                  {/if}
                </div>
              {/each}
            </div>
          {/if}
        </div>

        <div class="relative mt-2 h-4 px-1">
          {#each xLabels as label}
            <span
              class="absolute -translate-x-1/2 whitespace-nowrap text-[10px] {label.isToday
                ? 'font-medium text-[var(--ellmgate-primary)]'
                : 'text-[var(--ellmgate-text-secondary)]'}"
              style="left: {xLabelPositionPercent(label.index, chartRows.length)}%"
            >
              {label.text}
            </span>
          {/each}
        </div>
      </div>
    </div>
  {/if}
{/if}
