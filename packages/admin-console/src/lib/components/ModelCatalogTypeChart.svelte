<script lang="ts">
  import {
    buildModelCatalogChartSegments,
    buildModelCatalogDisplayColumns,
    buildModelCatalogLinePoints,
    buildModelCatalogPieRings,
    buildModelCatalogSummaryLine,
    chartShortLabel,
    modelCatalogBarHeightPercent,
    modelCatalogBarSlotClass,
    type ModelCatalogChartType,
    type ModelCatalogChartView,
    type ModelCatalogDisplayColumn,
    type ModelCatalogFilter,
  } from "#lib/model-catalog-utils.ts"
  import {
    CHART_HEIGHT_PX,
    lineAreaPathFromPoints,
    linePathFromPoints,
    yAxisTickValues,
  } from "#lib/utils/usage-chart.ts"
  import type { ModelType } from "@vindcom/platform-core/schemas/llm-config"

  let {
    models = [] as Array<{ modelType: ModelType }>,
    selectedFilter = "all" as ModelCatalogFilter,
    chartType = "bar" as ModelCatalogChartType,
    chartView = "active-only" as ModelCatalogChartView,
    loading = false,
    onSelectFilter,
  }: {
    models?: Array<{ modelType: ModelType }>
    selectedFilter?: ModelCatalogFilter
    chartType?: ModelCatalogChartType
    chartView?: ModelCatalogChartView
    loading?: boolean
    onSelectFilter?: (filter: ModelCatalogFilter) => void
  } = $props()

  const segments = $derived(buildModelCatalogChartSegments(models))
  const displayColumns = $derived(buildModelCatalogDisplayColumns(segments, models.length, chartView))
  const pieRings = $derived(buildModelCatalogPieRings(segments))
  const legendSegments = $derived(segments.filter((segment) => segment.count > 0))
  const totalCount = $derived(models.length)
  const maxCount = $derived(Math.max(totalCount, 1))
  const yTicks = $derived(yAxisTickValues(maxCount))
  const summaryLine = $derived(buildModelCatalogSummaryLine(segments, totalCount, selectedFilter))
  const barSlotClass = $derived(modelCatalogBarSlotClass(displayColumns.length))
  const linePoints = $derived(buildModelCatalogLinePoints(displayColumns, maxCount))
  const linePath = $derived(linePathFromPoints(linePoints))
  const lineAreaPath = $derived(lineAreaPathFromPoints(linePoints))
  const lineGradientId = $derived(`model-catalog-line-${Math.random().toString(36).slice(2, 8)}`)

  let hoveredBarIndex = $state<number | null>(null)
  let hoveredLineIndex = $state<number | null>(null)
  let hoveredPieKey = $state<ModelCatalogFilter | null>(null)

  function clearPieHover() {
    hoveredPieKey = null
  }

  const hoveredColumn = $derived(
    hoveredBarIndex === null ? null : displayColumns[hoveredBarIndex] ?? null,
  )

  const hoveredLinePoint = $derived(
    hoveredLineIndex === null ? null : linePoints[hoveredLineIndex] ?? null,
  )

  function handleSelect(filter: ModelCatalogFilter, selectable: boolean) {
    if (!selectable || !onSelectFilter) return
    onSelectFilter(filter)
  }

  function columnIsSelected(column: ModelCatalogDisplayColumn): boolean {
    return selectedFilter === column.id
  }

  function renderTooltip(column: ModelCatalogDisplayColumn) {
    return {
      title: column.label,
      body:
        column.count > 0
          ? `${column.count.toLocaleString()} model${column.count === 1 ? "" : "s"}${column.isTotal ? "" : ` · ${column.sharePercent}% of catalog`}`
          : "Coming soon",
      description: column.isTotal ? undefined : column.description,
    }
  }
</script>

{#if loading}
  <div class="flex gap-3">
    <div class="w-10 shrink-0 animate-pulse rounded bg-slate-200 dark:bg-slate-700" style="height: {CHART_HEIGHT_PX}px"></div>
    <div class="flex flex-1 items-end justify-center gap-3 animate-pulse" style="height: {CHART_HEIGHT_PX}px">
      {#each [35, 55, 40, 70] as heightPct}
        <div class="w-14 rounded-t bg-slate-200 dark:bg-slate-700" style="height: {heightPct}%"></div>
      {/each}
    </div>
  </div>
{:else if displayColumns.length <= 1 && totalCount === 0}
  <div
    class="flex items-center justify-center rounded-lg border border-dashed border-slate-200 text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400"
    style="height: {CHART_HEIGHT_PX}px"
  >
    No models configured yet.
  </div>
{:else}
  <p class="mb-3 text-xs text-[var(--ellmgate-text-secondary)]">
    <span class="font-medium text-[var(--ellmgate-text)]">Catalog overview</span>
    · {summaryLine}
  </p>

  {#if chartType === "pie"}
    <p class="mb-3 text-xs text-[var(--ellmgate-text-secondary)]">
      <span class="font-medium text-[var(--ellmgate-text)]">Type mix</span>
      {#if totalCount > 0}
        · {totalCount.toLocaleString()} model{totalCount === 1 ? "" : "s"} total
      {:else}
        · No models configured yet
      {/if}
    </p>
  {/if}

  {#if legendSegments.length > 0}
    <div class="mb-3 flex flex-wrap gap-x-4 gap-y-1">
      {#if chartType !== "pie"}
        <span class="inline-flex items-center gap-1.5 text-[10px] text-[var(--ellmgate-text-secondary)]">
          <span class="h-2 w-2 rounded-sm bg-slate-400"></span>
          Total
        </span>
      {/if}
      {#each legendSegments as segment (segment.id)}
        <span class="inline-flex items-center gap-1.5 text-[10px] text-[var(--ellmgate-text-secondary)]">
          <span class="h-2 w-2 rounded-sm {segment.colorClass}"></span>
          {segment.label}
        </span>
      {/each}
    </div>
  {/if}

  {#if chartType === "pie"}
    {#if pieRings.length === 0}
      <div
        class="flex items-center justify-center rounded-lg border border-dashed border-slate-200 text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400"
        style="height: {CHART_HEIGHT_PX}px"
      >
        No models configured yet.
      </div>
    {:else}
      <div
        class="grid grid-cols-1 items-start gap-6 md:grid-cols-[minmax(0,220px)_1fr]"
        role="group"
        onmouseleave={clearPieHover}
      >
        <div class="mx-auto w-full max-w-[220px]" style="height: {CHART_HEIGHT_PX}px">
          <svg viewBox="0 0 100 100" class="h-full w-full" role="img" aria-label="Model catalog ring chart by type">
            {#each pieRings as ring (ring.id)}
              <path
                d={ring.trackPath}
                fill="currentColor"
                class="text-[var(--ellmgate-border)]"
              />
              <path
                d={ring.fillPath}
                fill={ring.color}
                class="cursor-pointer transition-opacity"
                class:opacity-100={hoveredPieKey === null || hoveredPieKey === ring.id}
                class:opacity-45={hoveredPieKey !== null && hoveredPieKey !== ring.id}
                role="button"
                tabindex="0"
                aria-label="{ring.label}: {ring.count} models ({ring.sharePercent}%)"
                onclick={() => handleSelect(ring.id, ring.selectable)}
                onkeydown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault()
                    handleSelect(ring.id, ring.selectable)
                  }
                }}
                onmouseenter={() => { hoveredPieKey = ring.id }}
                onfocus={() => { hoveredPieKey = ring.id }}
                onblur={clearPieHover}
              />
            {/each}
          </svg>
        </div>
        <div class="space-y-2">
          {#each pieRings as ring (ring.id)}
            <button
              type="button"
              class="flex w-full items-center justify-between gap-3 rounded-lg border border-transparent px-3 py-2 text-left text-xs transition-colors cursor-pointer
                {selectedFilter === ring.id
                ? 'ring-1 chart-accent-ring bg-slate-50 dark:bg-slate-800'
                : ''}
                {hoveredPieKey === ring.id
                ? 'ring-1 chart-accent-ring bg-slate-50 dark:bg-slate-800'
                : ''}"
              onclick={() => handleSelect(ring.id, ring.selectable)}
              onmouseenter={() => { hoveredPieKey = ring.id }}
            >
              <span class="inline-flex items-center gap-2 text-[var(--ellmgate-text)]">
                <span class="h-2.5 w-2.5 rounded-sm {ring.colorClass}"></span>
                {ring.label}
              </span>
              <span class="tabular-nums text-[var(--ellmgate-text-secondary)]">
                {ring.count.toLocaleString()} ({ring.sharePercent}%)
              </span>
            </button>
          {/each}
        </div>
      </div>
    {/if}
  {:else}
    <div class="flex gap-2">
      <div
        class="flex w-10 shrink-0 flex-col justify-between py-0.5 text-right text-[10px] tabular-nums text-slate-400"
        style="height: {CHART_HEIGHT_PX}px"
        aria-hidden="true"
      >
        {#each yTicks as tick}
          <span>{tick.toLocaleString()}</span>
        {/each}
      </div>

      <div class="min-w-0 flex-1">
        <div
          class="relative border-b border-l border-[var(--ellmgate-border)]"
          style="height: {CHART_HEIGHT_PX}px"
          role="img"
          aria-label="Model catalog {chartType} chart by type"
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
                  <stop offset="0%" stop-color="#6366f1" stop-opacity="0.25" />
                  <stop offset="100%" stop-color="#6366f1" stop-opacity="0" />
                </linearGradient>
              </defs>
              {#if lineAreaPath}
                <path d={lineAreaPath} fill="url(#{lineGradientId})" />
              {/if}
              {#if linePath}
                <path
                  d={linePath}
                  fill="none"
                  stroke="#6366f1"
                  stroke-width="2"
                  vector-effect="non-scaling-stroke"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              {/if}
            </svg>

            {#if hoveredLinePoint}
              <div
                class="pointer-events-none absolute z-20 mb-2 -translate-x-1/2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg dark:border-slate-700 dark:bg-slate-900"
                style="left: {hoveredLinePoint.xPercent}%; bottom: calc(100% - {hoveredLinePoint.yPercent}%);"
                role="tooltip"
              >
                <p class="font-medium text-[var(--ellmgate-text)]">{hoveredLinePoint.label}</p>
                <p class="mt-1 tabular-nums text-[var(--ellmgate-text-secondary)]">
                  {hoveredLinePoint.count.toLocaleString()} model{hoveredLinePoint.count === 1 ? "" : "s"}
                </p>
              </div>
            {/if}

            <div class="absolute inset-0 px-1 pb-px">
              {#each linePoints as point}
                {#if point.count > 0}
                  <button
                    type="button"
                    class="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-[var(--ellmgate-primary)] shadow-sm transition-transform dark:border-slate-900"
                    class:scale-125={hoveredLineIndex === point.index}
                    style="left: {point.xPercent}%; top: {point.yPercent}%;"
                    aria-label="{point.label}: {point.count} models"
                    onclick={() => handleSelect(point.columnId, true)}
                    onmouseenter={() => { hoveredLineIndex = point.index }}
                    onmouseleave={() => { hoveredLineIndex = null }}
                    onfocus={() => { hoveredLineIndex = point.index }}
                    onblur={() => { hoveredLineIndex = null }}
                  ></button>
                {/if}
              {/each}
            </div>
          {:else}
            <div
              class="absolute inset-0 flex items-end justify-center gap-3 px-1 pb-px"
              role="group"
              onmouseleave={() => { hoveredBarIndex = null }}
            >
              {#each displayColumns as column, index (column.id)}
                {@const hasModels = column.count > 0}
                {@const isSelected = columnIsSelected(column)}
                {@const isHovered = hoveredBarIndex === index}
                {@const tooltip = renderTooltip(column)}
                <button
                  type="button"
                  class="relative flex h-full shrink-0 cursor-crosshair flex-col justify-end {barSlotClass}"
                  class:ring-1={isSelected}
                  class:chart-accent-ring={isSelected}
                  class:ring-inset={isSelected}
                  class:rounded-t={isSelected}
                  class:bg-slate-50={isHovered}
                  class:dark:bg-slate-800={isHovered}
                  disabled={!column.selectable}
                  onmouseenter={() => { hoveredBarIndex = index }}
                  onfocus={() => { hoveredBarIndex = index }}
                  onblur={() => { hoveredBarIndex = null }}
                  onclick={() => handleSelect(column.id, column.selectable)}
                  aria-label="{column.label}: {hasModels ? `${column.count} models` : 'no models'}"
                >
                  {#if isHovered}
                    <div
                      class="pointer-events-none absolute bottom-full left-1/2 z-20 mb-2 min-w-[200px] -translate-x-1/2 rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs shadow-lg dark:border-slate-700 dark:bg-slate-900"
                      role="tooltip"
                    >
                      <p class="font-medium text-[var(--ellmgate-text)]">{tooltip.title}</p>
                      <p class="mt-1 tabular-nums text-[var(--ellmgate-text-secondary)]">{tooltip.body}</p>
                      {#if tooltip.description}
                        <p class="mt-1 text-[var(--ellmgate-text-secondary)]">{tooltip.description}</p>
                      {/if}
                    </div>
                  {/if}
                  {#if hasModels}
                    <div
                      class="w-full overflow-hidden rounded-t {column.colorClass} transition-opacity"
                      class:opacity-100={hoveredBarIndex === null || isHovered}
                      class:opacity-40={hoveredBarIndex !== null && !isHovered}
                      style="height: {modelCatalogBarHeightPercent(column.count, maxCount)}%"
                    ></div>
                  {/if}
                </button>
              {/each}
            </div>
          {/if}
        </div>

        <div class="mt-2 flex justify-center gap-3 px-1">
          {#each displayColumns as column (column.id)}
            <span
              class="shrink-0 text-center text-[10px] {barSlotClass}
                {columnIsSelected(column)
                ? 'font-medium text-[var(--ellmgate-primary)]'
                : 'text-slate-400'}"
            >
              {column.isTotal ? "Total" : chartShortLabel(column.label)}
            </span>
          {/each}
        </div>
      </div>
    </div>
  {/if}
{/if}
