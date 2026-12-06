import { z } from "zod"

export const USAGE_REPORT_MAX_SPAN_DAYS = 366

const DAY_MS = 86_400_000

export const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

type DateRange = { readonly from: string; readonly to: string }

function startOf(day: string): number {
  return Date.parse(`${day}T00:00:00Z`)
}

export function checkUsageRange(range: DateRange, ctx: z.RefinementCtx): void {
  if (Number.isNaN(startOf(range.from))) {
    ctx.addIssue({ code: "custom", path: ["from"], message: "Must be a calendar date" })
    return
  }
  if (Number.isNaN(startOf(range.to))) {
    ctx.addIssue({ code: "custom", path: ["to"], message: "Must be a calendar date" })
    return
  }
  const span = (startOf(range.to) - startOf(range.from)) / DAY_MS
  if (span < 0) {
    ctx.addIssue({ code: "custom", path: ["to"], message: "Must not be before from" })
    return
  }
  if (span >= USAGE_REPORT_MAX_SPAN_DAYS) {
    ctx.addIssue({
      code: "custom",
      path: ["to"],
      message: `The date range may cover at most ${USAGE_REPORT_MAX_SPAN_DAYS} days`,
    })
  }
}

export const UsageRangeQuery = z.object({ from: IsoDate, to: IsoDate }).superRefine(checkUsageRange)
