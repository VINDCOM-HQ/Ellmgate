import type { UsageDayRow } from "./usage-metrics"
import { formatCost, formatTokens, totalTokensFromRow, uncachedInputTokens, visibleOutputTokens } from "./usage-metrics"

export type TokenStackKey = "inputTokens" | "outputTokens" | "reasoningTokens" | "cacheReadTokens" | "cacheWriteTokens"

export type TokenStackSegment = {
  key: TokenStackKey
  label: string
  colorClass: string
  strokeColor: string
}

export const TOKEN_STACK_SEGMENTS: TokenStackSegment[] = [
  { key: "inputTokens", label: "Input", colorClass: "bg-[var(--ellmgate-steel)]", strokeColor: "#2B5C8A" },
  { key: "outputTokens", label: "Output", colorClass: "bg-[var(--ellmgate-accent)]", strokeColor: "#21B6C7" },
  { key: "reasoningTokens", label: "Reasoning", colorClass: "bg-[var(--ellmgate-warning)]", strokeColor: "#D6A13A" },
  { key: "cacheReadTokens", label: "Cache read", colorClass: "bg-[var(--ellmgate-primary)]", strokeColor: "#3FBF8F" },
  {
    key: "cacheWriteTokens",
    label: "Cache write",
    colorClass: "bg-[var(--ellmgate-text-secondary)]",
    strokeColor: "var(--ellmgate-text-secondary)",
  },
]

export type DashboardUsageChartType = "bar" | "line" | "pie"

export const CHART_HEIGHT_PX = 200

export function stackSegmentValue(row: UsageDayRow, key: TokenStackKey): number {
  if (key === "inputTokens") return uncachedInputTokens(row)
  if (key === "outputTokens") return visibleOutputTokens(row)
  const value = row[key]
  return typeof value === "number" && value > 0 ? value : 0
}

export function barHeightPercent(row: UsageDayRow, maxTokens: number): number {
  if (maxTokens <= 0) return 0
  const total = totalTokensFromRow(row)
  if (total <= 0) return 0
  return Math.max((total / maxTokens) * 100, total > 0 ? 2 : 0)
}

export function segmentHeightWithinBarPercent(row: UsageDayRow, key: TokenStackKey): number {
  const total = totalTokensFromRow(row)
  if (total <= 0) return 0
  return (stackSegmentValue(row, key) / total) * 100
}

export function yAxisTickValues(maxTokens: number): number[] {
  if (maxTokens <= 0) return [0]
  return [1, 0.75, 0.5, 0.25, 0].map((fraction) => Math.round(maxTokens * fraction))
}

export function formatChartDate(isoDate: string): string {
  const parsed = new Date(`${isoDate}T12:00:00`)
  if (Number.isNaN(parsed.getTime())) return isoDate
  return parsed.toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

export function formatChartDateLong(isoDate: string): string {
  const parsed = new Date(`${isoDate}T12:00:00`)
  if (Number.isNaN(parsed.getTime())) return isoDate
  return parsed.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  })
}

export function segmentSharePercent(row: UsageDayRow, key: TokenStackKey): number {
  const total = totalTokensFromRow(row)
  if (total <= 0) return 0
  return Math.round((stackSegmentValue(row, key) / total) * 1000) / 10
}

export type BarHoverSegmentLine = {
  key: TokenStackKey
  label: string
  colorClass: string
  tokens: number
  sharePercent: number
}

export type BarHoverDetail = {
  date: string
  dateLabel: string
  isToday: boolean
  hasUsage: boolean
  totalTokens: number
  costMicroCents: number
  requestCount: number
  unpricedRequestCount: number
  estimatedRequestCount: number
  segments: BarHoverSegmentLine[]
}

export function buildBarHoverDetail(
  row: UsageDayRow,
  now = new Date(),
  view: DashboardUsageView = "day",
): BarHoverDetail {
  const total = totalTokensFromRow(row)
  const segments = TOKEN_STACK_SEGMENTS.flatMap((segment) => {
    const tokens = stackSegmentValue(row, segment.key)
    if (tokens <= 0) return []
    return [
      {
        key: segment.key,
        label: segment.label,
        colorClass: segment.colorClass,
        tokens,
        sharePercent: segmentSharePercent(row, segment.key),
      },
    ]
  })

  return {
    date: row.date,
    dateLabel: formatChartDateLongForView(row.date, view),
    isToday: isCurrentPeriodIsoDate(row.date, view, now),
    hasUsage: total > 0,
    totalTokens: total,
    costMicroCents: row.costMicroCents,
    requestCount: row.requestCount,
    unpricedRequestCount: row.unpricedRequestCount ?? 0,
    estimatedRequestCount: row.estimatedRequestCount ?? 0,
    segments,
  }
}

export function formatDaySummary(row: UsageDayRow): string {
  const total = totalTokensFromRow(row)
  return `${formatTokens(total)} tokens · ${formatCost(row.costMicroCents)} known cost · ${row.requestCount.toLocaleString()} requests · ${row.unpricedRequestCount ?? 0} unpriced`
}

export function segmentTooltip(row: UsageDayRow, segment: TokenStackSegment): string {
  const value = stackSegmentValue(row, segment.key)
  return `${segment.label}: ${formatTokens(value)}`
}

export function barTooltip(row: UsageDayRow): string {
  const total = totalTokensFromRow(row)
  if (total <= 0) return `${row.date}: no usage`
  return `${row.date}: ${formatTokens(total)} tokens, ${formatCost(row.costMicroCents)}`
}

export function emptyUsageDayRow(date: string): UsageDayRow {
  return {
    date,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costMicroCents: 0,
    requestCount: 0,
  }
}

export function isoDateLocal(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

export function monthEndIsoDate(date: Date): string {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).toISOString().slice(0, 10)
}

export function defaultUsageDateRange(now: Date = new Date()): { from: string; to: string } {
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10)
  return { from, to: now.toISOString().slice(0, 10) }
}

export function enumerateDatesInclusive(from: string, to: string): string[] {
  const start = new Date(`${from}T12:00:00`)
  const end = new Date(`${to}T12:00:00`)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
    return []
  }

  const dates: string[] = []
  const cursor = new Date(start)
  while (cursor <= end) {
    dates.push(isoDateLocal(cursor))
    cursor.setDate(cursor.getDate() + 1)
  }
  return dates
}

export function addDaysLocal(date: Date, days: number): Date {
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return next
}

export type DashboardUsageView = "day" | "month" | "year"

export function dashboardUsageViewLabel(view: DashboardUsageView): string {
  if (view === "day") return "This month by day"
  if (view === "month") return "This year by month"
  return "2 years before and after"
}

export function dashboardUsageRange(view: DashboardUsageView, now = new Date()): { from: string; to: string } {
  const year = now.getUTCFullYear()
  if (view === "day") {
    const from = `${year}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`
    return { from, to: monthEndIsoDate(now) }
  }
  if (view === "month") {
    return { from: `${year}-01-01`, to: `${year}-12-31` }
  }
  return { from: `${year - 2}-01-01`, to: `${year + 2}-12-31` }
}

export function formatChartDateForView(isoDate: string, view: DashboardUsageView): string {
  if (view === "month") {
    const parsed = new Date(`${isoDate.slice(0, 7)}-01T12:00:00`)
    if (Number.isNaN(parsed.getTime())) return isoDate
    return parsed.toLocaleDateString(undefined, { month: "short" })
  }
  if (view === "year") {
    return isoDate.slice(0, 4)
  }
  return formatChartDate(isoDate)
}

export function formatChartDateLongForView(isoDate: string, view: DashboardUsageView): string {
  if (view === "month") {
    const parsed = new Date(`${isoDate.slice(0, 7)}-01T12:00:00`)
    if (Number.isNaN(parsed.getTime())) return isoDate
    return parsed.toLocaleDateString(undefined, { month: "long", year: "numeric" })
  }
  if (view === "year") {
    return isoDate.slice(0, 4)
  }
  return formatChartDateLong(isoDate)
}

export function formatChartRangeLabel(from: string, to: string, view: DashboardUsageView): string {
  if (view === "year") {
    const fromYear = from.slice(0, 4)
    const toYear = to.slice(0, 4)
    if (fromYear === toYear) return fromYear
    return `${fromYear} – ${toYear}`
  }
  if (view === "month" && from.slice(0, 4) === to.slice(0, 4)) {
    return from.slice(0, 4)
  }
  return `${formatChartDate(from)} – ${formatChartDate(to)}`
}

export function isCurrentPeriodIsoDate(isoDate: string, view: DashboardUsageView, now = new Date()): boolean {
  if (view === "month") {
    return isoDate.slice(0, 7) === isoDateLocal(now).slice(0, 7)
  }
  if (view === "year") {
    return isoDate.slice(0, 4) === String(now.getFullYear())
  }
  return isTodayIsoDate(isoDate, now)
}

function mergeUsageRows(existing: UsageDayRow, row: UsageDayRow): UsageDayRow {
  return {
    date: existing.date,
    inputTokens: existing.inputTokens + row.inputTokens,
    outputTokens: existing.outputTokens + row.outputTokens,
    reasoningTokens: existing.reasoningTokens + row.reasoningTokens,
    cacheReadTokens: existing.cacheReadTokens + row.cacheReadTokens,
    cacheWriteTokens: existing.cacheWriteTokens + row.cacheWriteTokens,
    costMicroCents: existing.costMicroCents + row.costMicroCents,
    requestCount: existing.requestCount + row.requestCount,
    unpricedRequestCount: (existing.unpricedRequestCount ?? 0) + (row.unpricedRequestCount ?? 0),
    estimatedRequestCount: (existing.estimatedRequestCount ?? 0) + (row.estimatedRequestCount ?? 0),
  }
}

export function enumerateMonthsInclusive(from: string, to: string): string[] {
  const start = new Date(`${from.slice(0, 7)}-01T12:00:00`)
  const end = new Date(`${to.slice(0, 7)}-01T12:00:00`)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
    return []
  }

  const months: string[] = []
  const cursor = new Date(start)
  while (cursor <= end) {
    months.push(`${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}`)
    cursor.setMonth(cursor.getMonth() + 1)
  }
  return months
}

export function enumerateYearsInclusive(from: string, to: string): string[] {
  const startYear = Number(from.slice(0, 4))
  const endYear = Number(to.slice(0, 4))
  if (!Number.isFinite(startYear) || !Number.isFinite(endYear) || startYear > endYear) {
    return []
  }

  const years: string[] = []
  for (let year = startYear; year <= endYear; year += 1) {
    years.push(String(year))
  }
  return years
}

export function aggregateUsageRowsByMonth(rows: UsageDayRow[], from: string, to: string): UsageDayRow[] {
  const byMonth = new Map<string, UsageDayRow>()
  for (const row of rows) {
    const monthKey = row.date.slice(0, 7)
    const bucketDate = `${monthKey}-01`
    const existing = byMonth.get(monthKey)
    byMonth.set(monthKey, existing ? mergeUsageRows(existing, row) : { ...row, date: bucketDate })
  }

  return enumerateMonthsInclusive(from, to).map((monthKey) => {
    const bucketDate = `${monthKey}-01`
    return byMonth.get(monthKey) ?? emptyUsageDayRow(bucketDate)
  })
}

export function aggregateUsageRowsByYear(rows: UsageDayRow[], from: string, to: string): UsageDayRow[] {
  const byYear = new Map<string, UsageDayRow>()
  for (const row of rows) {
    const yearKey = row.date.slice(0, 4)
    const bucketDate = `${yearKey}-01-01`
    const existing = byYear.get(yearKey)
    byYear.set(yearKey, existing ? mergeUsageRows(existing, row) : { ...row, date: bucketDate })
  }

  return enumerateYearsInclusive(from, to).map((yearKey) => {
    const bucketDate = `${yearKey}-01-01`
    return byYear.get(yearKey) ?? emptyUsageDayRow(bucketDate)
  })
}

export function prepareDashboardUsageChartRows(
  rows: UsageDayRow[],
  view: DashboardUsageView,
  from: string,
  to: string,
): UsageDayRow[] {
  if (view === "year") {
    return aggregateUsageRowsByYear(rows, from, to)
  }
  if (view === "month") {
    return aggregateUsageRowsByMonth(rows, from, to)
  }
  return fillDailyUsageRange(rows, from, to)
}

export function currentPeriodSummaryLabel(view: DashboardUsageView): string {
  if (view === "year") return "This year"
  if (view === "month") return "This month"
  return "Today"
}

export function chartAriaLabelForView(view: DashboardUsageView): string {
  if (view === "year") return "Yearly token usage stacked bar chart"
  if (view === "month") return "Monthly token usage stacked bar chart"
  return "Daily token usage stacked bar chart"
}

export function chartAriaLabelForType(type: DashboardUsageChartType, view: DashboardUsageView): string {
  if (type === "pie") return "Token usage breakdown ring chart"
  if (type === "line") {
    if (view === "year") return "Yearly token usage line chart"
    if (view === "month") return "Monthly token usage line chart"
    return "Daily token usage line chart"
  }
  return chartAriaLabelForView(view)
}

export type TokenSegmentTotal = {
  key: TokenStackKey
  label: string
  colorClass: string
  strokeColor: string
  tokens: number
}

export function aggregateTokenSegmentTotals(rows: UsageDayRow[]): TokenSegmentTotal[] {
  return TOKEN_STACK_SEGMENTS.flatMap((segment) => {
    const tokens = rows.reduce((sum, row) => sum + stackSegmentValue(row, segment.key), 0)
    if (tokens <= 0) return []
    return [{ ...segment, tokens }]
  })
}

export interface PieSliceLayout extends TokenSegmentTotal {
  sharePercent: number
  startAngle: number
  endAngle: number
  path: string
}

function polarToCartesian(cx: number, cy: number, radius: number, angleDegrees: number): { x: number; y: number } {
  const angleRadians = ((angleDegrees - 90) * Math.PI) / 180
  return {
    x: cx + radius * Math.cos(angleRadians),
    y: cy + radius * Math.sin(angleRadians),
  }
}

function describePieSlice(cx: number, cy: number, radius: number, startAngle: number, endAngle: number): string {
  const sweep = endAngle - startAngle
  if (sweep >= 359.999) {
    return [`M ${cx} ${cy - radius}`, `A ${radius} ${radius} 0 1 1 ${cx - 0.001} ${cy - radius}`, "Z"].join(" ")
  }
  const start = polarToCartesian(cx, cy, radius, endAngle)
  const end = polarToCartesian(cx, cy, radius, startAngle)
  const largeArc = sweep > 180 ? 1 : 0
  return `M ${cx} ${cy} L ${start.x} ${start.y} A ${radius} ${radius} 0 ${largeArc} 0 ${end.x} ${end.y} Z`
}

export function buildPieSliceLayouts(rows: UsageDayRow[], cx = 50, cy = 50, radius = 42): PieSliceLayout[] {
  const segments = aggregateTokenSegmentTotals(rows)
  const total = segments.reduce((sum, segment) => sum + segment.tokens, 0)
  if (total <= 0) return []

  let currentAngle = 0
  return segments.map((segment) => {
    const sweep = (segment.tokens / total) * 360
    const startAngle = currentAngle
    const endAngle = currentAngle + sweep
    currentAngle = endAngle
    return {
      ...segment,
      sharePercent: Math.round((segment.tokens / total) * 1000) / 10,
      startAngle,
      endAngle,
      path: describePieSlice(cx, cy, radius, startAngle, endAngle),
    }
  })
}

export type ConcentricRingInput = {
  key: string
  label: string
  value: number
  colorClass: string
  strokeColor: string
}

export type ConcentricRingLayout = ConcentricRingInput & {
  sharePercent: number
  innerRadius: number
  outerRadius: number
  fillPath: string
  trackPath: string
}

export interface PieRingLayout extends TokenSegmentTotal {
  sharePercent: number
  innerRadius: number
  outerRadius: number
  fillPath: string
  trackPath: string
}

function describeDonutSlice(
  cx: number,
  cy: number,
  innerRadius: number,
  outerRadius: number,
  startAngle: number,
  endAngle: number,
): string {
  const sweep = endAngle - startAngle
  if (sweep <= 0) return ""
  if (sweep >= 359.999) {
    const outerTop = polarToCartesian(cx, cy, outerRadius, 0)
    const innerTop = polarToCartesian(cx, cy, innerRadius, 0)
    return [
      `M ${outerTop.x} ${outerTop.y}`,
      `A ${outerRadius} ${outerRadius} 0 1 1 ${outerTop.x - 0.001} ${outerTop.y}`,
      `L ${innerTop.x} ${innerTop.y}`,
      `A ${innerRadius} ${innerRadius} 0 1 0 ${innerTop.x + 0.001} ${innerTop.y}`,
      "Z",
    ].join(" ")
  }
  const outerStart = polarToCartesian(cx, cy, outerRadius, startAngle)
  const outerEnd = polarToCartesian(cx, cy, outerRadius, endAngle)
  const innerEnd = polarToCartesian(cx, cy, innerRadius, endAngle)
  const innerStart = polarToCartesian(cx, cy, innerRadius, startAngle)
  const largeArc = sweep > 180 ? 1 : 0
  return [
    `M ${outerStart.x} ${outerStart.y}`,
    `A ${outerRadius} ${outerRadius} 0 ${largeArc} 1 ${outerEnd.x} ${outerEnd.y}`,
    `L ${innerEnd.x} ${innerEnd.y}`,
    `A ${innerRadius} ${innerRadius} 0 ${largeArc} 0 ${innerStart.x} ${innerStart.y}`,
    "Z",
  ].join(" ")
}

export function buildConcentricRingLayouts(
  segments: readonly ConcentricRingInput[],
  cx = 50,
  cy = 50,
  outerRadius = 42,
  innerHole = 4,
  ringGap = 1.2,
): ConcentricRingLayout[] {
  const active = segments.filter((segment) => segment.value > 0)
  const total = active.reduce((sum, segment) => sum + segment.value, 0)
  if (total <= 0) return []

  const count = active.length
  const available = outerRadius - innerHole
  const ringWidth = (available - ringGap * (count - 1)) / count

  return active.map((segment, index) => {
    const outerR = outerRadius - index * (ringWidth + ringGap)
    const innerR = outerR - ringWidth
    const sharePercent = Math.round((segment.value / total) * 1000) / 10
    const sweep = Math.max((segment.value / total) * 360, segment.value > 0 ? 2 : 0)
    return {
      ...segment,
      sharePercent,
      innerRadius: innerR,
      outerRadius: outerR,
      fillPath: describeDonutSlice(cx, cy, innerR, outerR, 0, sweep),
      trackPath: describeDonutSlice(cx, cy, innerR, outerR, 0, 360),
    }
  })
}

export function buildPieRingLayouts(
  rows: UsageDayRow[],
  cx = 50,
  cy = 50,
  outerRadius = 42,
  innerHole = 4,
  ringGap = 1.2,
): PieRingLayout[] {
  const segments = aggregateTokenSegmentTotals(rows)
  return buildConcentricRingLayouts(
    segments.map((segment) => ({
      key: segment.key,
      label: segment.label,
      value: segment.tokens,
      colorClass: segment.colorClass,
      strokeColor: segment.strokeColor,
    })),
    cx,
    cy,
    outerRadius,
    innerHole,
    ringGap,
  ).map((ring) => ({
    key: ring.key as TokenStackKey,
    label: ring.label,
    tokens: ring.value,
    colorClass: ring.colorClass,
    strokeColor: ring.strokeColor,
    sharePercent: ring.sharePercent,
    innerRadius: ring.innerRadius,
    outerRadius: ring.outerRadius,
    fillPath: ring.fillPath,
    trackPath: ring.trackPath,
  }))
}

export type LineChartPoint = {
  index: number
  date: string
  label: string
  tokens: number
  xPercent: number
  yPercent: number
}

export function buildLineChartPoints(
  rows: UsageDayRow[],
  maxTokens: number,
  view: DashboardUsageView = "day",
): LineChartPoint[] {
  if (rows.length === 0) return []
  return rows.map((row, index) => {
    const tokens = totalTokensFromRow(row)
    const yPercent = maxTokens > 0 ? 100 - (tokens / maxTokens) * 80 - 10 : 90
    return {
      index,
      date: row.date,
      label: formatChartDateForView(row.date, view),
      tokens,
      xPercent: rows.length <= 1 ? 50 : ((index + 0.5) / rows.length) * 100,
      yPercent,
    }
  })
}

export function linePathFromPoints(points: ReadonlyArray<{ xPercent: number; yPercent: number }>): string {
  if (points.length === 0) return ""
  return points
    .map((point, index) => `${index === 0 ? "M" : "L"}${point.xPercent.toFixed(2)},${point.yPercent.toFixed(2)}`)
    .join(" ")
}

export function lineAreaPathFromPoints(points: ReadonlyArray<{ xPercent: number; yPercent: number }>): string {
  const linePath = linePathFromPoints(points)
  if (!linePath) return ""
  return `${linePath} L100,100 L0,100 Z`
}

export function fillDailyUsageRange(rows: UsageDayRow[], from: string, to: string): UsageDayRow[] {
  const byDate = new Map(rows.map((row) => [row.date, row]))
  return enumerateDatesInclusive(from, to).map((date) => byDate.get(date) ?? emptyUsageDayRow(date))
}

export type XAxisLabel = {
  index: number
  text: string
  isToday: boolean
}

export function isTodayIsoDate(isoDate: string, now = new Date()): boolean {
  return isoDate === isoDateLocal(now)
}

function isSameCalendarMonth(dates: readonly string[]): boolean {
  if (dates.length === 0) return false
  const monthKey = dates[0].slice(0, 7)
  return dates.every((date) => date.slice(0, 7) === monthKey)
}

export function formatChartMonthDayLabel(isoDate: string): string {
  const parsed = new Date(`${isoDate}T12:00:00`)
  if (Number.isNaN(parsed.getTime())) return isoDate
  return String(parsed.getDate())
}

function formatXAxisLabel(isoDate: string, view: DashboardUsageView, sameMonthDaily: boolean): string {
  if (sameMonthDaily) return formatChartMonthDayLabel(isoDate)
  return formatChartDateForView(isoDate, view)
}

export function xAxisLabelsForRange(
  dates: string[],
  maxLabels = 8,
  now = new Date(),
  view: DashboardUsageView = "day",
): XAxisLabel[] {
  const dayCount = dates.length
  if (dayCount === 0) return []

  const sameMonthDaily = view === "day" && isSameCalendarMonth(dates)
  const labelLimit = sameMonthDaily ? Math.min(dayCount, 31) : maxLabels
  const showEveryDay = sameMonthDaily
    ? dayCount <= 31
    : view === "month" || view === "year"
      ? dayCount <= 14
      : dayCount <= 14

  if (dayCount === 1) {
    return [
      {
        index: 0,
        text: formatXAxisLabel(dates[0], view, sameMonthDaily),
        isToday: isCurrentPeriodIsoDate(dates[0], view, now),
      },
    ]
  }

  if (showEveryDay) {
    return dates.map((date, index) => ({
      index,
      text: formatXAxisLabel(date, view, sameMonthDaily),
      isToday: isCurrentPeriodIsoDate(date, view, now),
    }))
  }

  const step = Math.max(1, Math.ceil((dayCount - 1) / (labelLimit - 1)))
  const labels: XAxisLabel[] = []
  for (let index = 0; index < dayCount; index += step) {
    labels.push({
      index,
      text: formatXAxisLabel(dates[index], view, sameMonthDaily),
      isToday: isCurrentPeriodIsoDate(dates[index], view, now),
    })
  }

  const lastIndex = dayCount - 1
  const last = labels[labels.length - 1]
  if (!last || last.index !== lastIndex) {
    labels.push({
      index: lastIndex,
      text: formatXAxisLabel(dates[lastIndex], view, sameMonthDaily),
      isToday: isCurrentPeriodIsoDate(dates[lastIndex], view, now),
    })
  }

  const currentIndex = dates.findIndex((date) => isCurrentPeriodIsoDate(date, view, now))
  if (currentIndex >= 0 && !labels.some((label) => label.index === currentIndex)) {
    labels.push({
      index: currentIndex,
      text: formatXAxisLabel(dates[currentIndex], view, sameMonthDaily),
      isToday: true,
    })
    labels.sort((a, b) => a.index - b.index)
  }

  return labels
}

export function xLabelPositionPercent(index: number, total: number): number {
  if (total <= 0) return 0
  if (total === 1) return 50
  return ((index + 0.5) / total) * 100
}
