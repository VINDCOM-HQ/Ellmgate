import { z } from "zod"

const ISO_DURATION = /^P(?:(\d{1,4})D)?(?:T(?:(\d{1,5})H)?(?:(\d{1,6})M)?(?:(\d{1,7})S)?)?$/

const MS = { day: 86_400_000, hour: 3_600_000, minute: 60_000, second: 1000 } as const

export const MAX_CLOCK_ADVANCE_MS = 400 * MS.day

export function durationMs(text: string): number | null {
  const match = ISO_DURATION.exec(text)
  if (match === null || text === "P" || text.endsWith("T")) return null
  const [, days, hours, minutes, seconds] = match
  const total =
    Number(days ?? 0) * MS.day +
    Number(hours ?? 0) * MS.hour +
    Number(minutes ?? 0) * MS.minute +
    Number(seconds ?? 0) * MS.second
  return total > 0 && total <= MAX_CLOCK_ADVANCE_MS ? total : null
}

export const Duration = z.string().refine((text) => durationMs(text) !== null, {
  message: "a clock advance is an ISO 8601 duration such as PT2H or P1DT30M, above zero and at most 400 days",
})
