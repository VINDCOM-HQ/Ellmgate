import { describe, expect, it } from "bun:test"
import {
  aggregateUsageRowsByMonth,
  aggregateUsageRowsByYear,
  buildLineChartPoints,
  buildPieRingLayouts,
  buildPieSliceLayouts,
  barHeightPercent,
  buildBarHoverDetail,
  dashboardUsageRange,
  defaultUsageDateRange,
  dashboardUsageViewLabel,
  enumerateDatesInclusive,
  enumerateMonthsInclusive,
  fillDailyUsageRange,
  formatChartDate,
  formatChartDateForView,
  formatChartRangeLabel,
  formatDaySummary,
  prepareDashboardUsageChartRows,
  segmentHeightWithinBarPercent,
  stackSegmentValue,
  xAxisLabelsForRange,
  xLabelPositionPercent,
  yAxisTickValues,
} from "./usage-chart"
import { totalTokensFromRow } from "./usage-metrics"
import type { UsageDayRow } from "./usage-metrics"

const sampleRow: UsageDayRow = {
  date: "2026-06-15",
  inputTokens: 500,
  outputTokens: 500,
  reasoningTokens: 200,
  cacheReadTokens: 100,
  cacheWriteTokens: 20,
  costMicroCents: 50_000_000,
  requestCount: 12,
}

describe("usage-chart", () => {
  it("computes bar height relative to max", () => {
    expect(barHeightPercent(sampleRow, 1020)).toBe(100)
    expect(barHeightPercent(sampleRow, 2040)).toBe(50)
  })

  it("computes segment shares within a bar", () => {
    expect(segmentHeightWithinBarPercent(sampleRow, "inputTokens")).toBeCloseTo(39.2157, 4)
    expect(segmentHeightWithinBarPercent(sampleRow, "outputTokens")).toBeCloseTo(29.4118, 4)
  })

  it("returns y-axis ticks from max down to zero", () => {
    expect(yAxisTickValues(1000)).toEqual([1000, 750, 500, 250, 0])
  })

  it("formats chart dates for display", () => {
    expect(formatChartDate("2026-06-15")).toMatch(/Jun/)
    expect(formatChartDate("2026-06-15")).toMatch(/15/)
  })

  it("builds a single-day summary line", () => {
    expect(formatDaySummary(sampleRow)).toContain("1.0K tokens")
    expect(formatDaySummary(sampleRow)).toContain("$0.50")
    expect(formatDaySummary(sampleRow)).toContain("12 requests")
  })

  it("reads stack segment values", () => {
    expect(stackSegmentValue(sampleRow, "inputTokens")).toBe(400)
    expect(stackSegmentValue({ ...sampleRow, outputTokens: 0 }, "outputTokens")).toBe(0)
  })

  it("fills missing days in a date range with zero rows", () => {
    const filled = fillDailyUsageRange([sampleRow], "2026-06-13", "2026-06-15")
    expect(filled).toHaveLength(3)
    expect(filled[0].date).toBe("2026-06-13")
    expect(totalTokensFromRow(filled[0])).toBe(0)
    expect(filled[2].date).toBe("2026-06-15")
    expect(totalTokensFromRow(filled[2])).toBe(1020)
  })

  it("builds dynamic x-axis labels for daily data in one month", () => {
    const dates = enumerateDatesInclusive("2026-06-01", "2026-06-30")
    const labels = xAxisLabelsForRange(dates, 8, new Date("2026-06-15T12:00:00"), "day")
    expect(labels).toHaveLength(30)
    expect(labels[0].text).toBe("1")
    expect(labels[14].text).toBe("15")
    expect(labels[29].text).toBe("30")
    expect(labels.some((label) => label.isToday)).toBe(true)
    expect(labels[0].index).toBe(0)
    expect(labels[labels.length - 1].index).toBe(dates.length - 1)
  })

  it("shows every month label for the current year view", () => {
    const dates = enumerateMonthsInclusive("2026-01-01", "2026-12-31").map((monthKey) => `${monthKey}-01`)
    const labels = xAxisLabelsForRange(dates, 8, new Date("2026-06-21T12:00:00"), "month")
    expect(labels).toHaveLength(12)
    expect(labels[0].text).toMatch(/Jan/)
    expect(labels[11].text).toMatch(/Dec/)
    expect(labels[5].isToday).toBe(true)
  })

  it("covers the full current month in day view", () => {
    const now = new Date("2026-06-18T12:00:00")
    expect(dashboardUsageRange("day", now)).toEqual({ from: "2026-06-01", to: "2026-06-30" })
    const filled = fillDailyUsageRange([], "2026-06-01", "2026-06-30")
    expect(filled).toHaveLength(30)
  })

  it("positions x labels at slot centers across the chart width", () => {
    expect(xLabelPositionPercent(0, 10)).toBe(5)
    expect(xLabelPositionPercent(9, 10)).toBe(95)
    expect(xLabelPositionPercent(0, 1)).toBe(50)
    expect(xLabelPositionPercent(14, 30)).toBeCloseTo(48.333, 2)
  })

  it("builds hover detail with segment breakdown", () => {
    const detail = buildBarHoverDetail(sampleRow, new Date("2026-06-15T12:00:00"))
    expect(detail.hasUsage).toBe(true)
    expect(detail.isToday).toBe(true)
    expect(detail.totalTokens).toBe(1020)
    expect(detail.segments).toHaveLength(5)
    expect(detail.segments.reduce((sum, segment) => sum + segment.tokens, 0)).toBe(detail.totalTokens)
    expect(detail.segments[0]).toMatchObject({ label: "Input", tokens: 400, sharePercent: 39.2 })
  })

  it("returns dashboard ranges for day, month, and year views", () => {
    const now = new Date("2026-06-18T12:00:00")
    expect(dashboardUsageRange("day", now)).toEqual({ from: "2026-06-01", to: "2026-06-30" })
    expect(dashboardUsageRange("month", now)).toEqual({ from: "2026-01-01", to: "2026-12-31" })
    expect(dashboardUsageRange("year", now)).toEqual({ from: "2024-01-01", to: "2028-12-31" })
  })

  it("defaults the usage range to the UTC month so it matches UTC usage dates", () => {
    expect(defaultUsageDateRange(new Date("2026-10-31T23:30:00.000Z"))).toEqual({
      from: "2026-10-01",
      to: "2026-10-31",
    })
    expect(defaultUsageDateRange(new Date("2026-11-01T00:30:00.000Z"))).toEqual({
      from: "2026-11-01",
      to: "2026-11-01",
    })
  })

  it("labels dashboard usage views", () => {
    expect(dashboardUsageViewLabel("day")).toBe("This month by day")
    expect(dashboardUsageViewLabel("month")).toBe("This year by month")
    expect(dashboardUsageViewLabel("year")).toBe("2 years before and after")
  })

  it("aggregates daily rows into monthly buckets", () => {
    const rows: UsageDayRow[] = [
      { ...sampleRow, date: "2026-06-01", inputTokens: 100 },
      { ...sampleRow, date: "2026-06-15", inputTokens: 200 },
      { ...sampleRow, date: "2026-05-10", inputTokens: 50 },
    ]
    const monthly = aggregateUsageRowsByMonth(rows, "2026-01-01", "2026-06-30")
    expect(monthly).toHaveLength(6)
    expect(monthly[4].date).toBe("2026-05-01")
    expect(monthly[4].inputTokens).toBe(50)
    expect(monthly[5].date).toBe("2026-06-01")
    expect(monthly[5].inputTokens).toBe(300)
  })

  it("aggregates daily rows into yearly buckets", () => {
    const rows: UsageDayRow[] = [
      { ...sampleRow, date: "2025-06-01", inputTokens: 100 },
      { ...sampleRow, date: "2026-06-15", inputTokens: 200 },
    ]
    const yearly = aggregateUsageRowsByYear(rows, "2024-01-01", "2028-12-31")
    expect(yearly).toHaveLength(5)
    expect(yearly[1].date).toBe("2025-01-01")
    expect(yearly[1].inputTokens).toBe(100)
    expect(yearly[3].date).toBe("2027-01-01")
    expect(totalTokensFromRow(yearly[3])).toBe(0)
  })

  it("prepares chart rows by dashboard view", () => {
    const rows: UsageDayRow[] = [
      { ...sampleRow, date: "2026-06-01" },
      { ...sampleRow, date: "2026-06-15", inputTokens: 200 },
    ]
    const daily = prepareDashboardUsageChartRows(rows, "day", "2026-06-01", "2026-06-15")
    expect(daily).toHaveLength(15)
    const monthly = prepareDashboardUsageChartRows(rows, "month", "2026-01-01", "2026-12-31")
    expect(monthly).toHaveLength(12)
    expect(monthly[5].inputTokens).toBe(700)
    const yearly = prepareDashboardUsageChartRows(rows, "year", "2024-01-01", "2028-12-31")
    expect(yearly).toHaveLength(5)
    expect(yearly[2].inputTokens).toBe(700)
  })

  it("formats axis labels for year and month views", () => {
    expect(formatChartDateForView("2026-01-01", "month")).toMatch(/Jan/)
    expect(formatChartDateForView("2026-01-01", "year")).toBe("2026")
    expect(formatChartDateForView("2026-06-15", "day")).toMatch(/Jun/)
    expect(formatChartRangeLabel("2026-01-01", "2026-12-31", "month")).toBe("2026")
    expect(formatChartRangeLabel("2024-01-01", "2028-12-31", "year")).toBe("2024 – 2028")
  })

  it("builds pie slices from aggregated token segments", () => {
    const slices = buildPieSliceLayouts([
      sampleRow,
      { ...sampleRow, date: "2026-06-16", inputTokens: 100, outputTokens: 0 },
    ])
    expect(slices.length).toBeGreaterThan(0)
    expect(slices.reduce((sum, slice) => sum + slice.sharePercent, 0)).toBeCloseTo(100, 0)
    expect(slices.every((slice) => slice.path.length > 0)).toBe(true)
  })

  it("builds concentric pie rings from aggregated token segments", () => {
    const rings = buildPieRingLayouts([
      sampleRow,
      { ...sampleRow, date: "2026-06-16", inputTokens: 100, outputTokens: 0 },
    ])
    expect(rings.length).toBeGreaterThan(0)
    expect(rings.reduce((sum, ring) => sum + ring.sharePercent, 0)).toBeCloseTo(100, 0)
    expect(rings.every((ring) => ring.fillPath.length > 0 && ring.trackPath.length > 0)).toBe(true)
    expect(rings.every((ring) => ring.innerRadius < ring.outerRadius)).toBe(true)
    for (let index = 1; index < rings.length; index += 1) {
      expect(rings[index].outerRadius).toBeLessThan(rings[index - 1].innerRadius)
    }
  })

  it("builds line chart points across a range", () => {
    const points = buildLineChartPoints(
      [
        { ...sampleRow, date: "2026-06-01", inputTokens: 100 },
        { ...sampleRow, date: "2026-06-15", inputTokens: 500 },
      ],
      1000,
      "month",
    )
    expect(points).toHaveLength(2)
    expect(points[0].xPercent).toBe(25)
    expect(points[1].xPercent).toBe(75)
    expect(points[1].yPercent).toBeLessThan(points[0].yPercent)
  })
})
